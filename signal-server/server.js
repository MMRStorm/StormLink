"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { WebSocketServer } = require("ws");

function loadDotEnv(filePath) {
    if (!fs.existsSync(filePath)) return;
    const content = fs.readFileSync(filePath, "utf8");
    for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#")) continue;
        const eq = line.indexOf("=");
        if (eq <= 0) continue;
        const key = line.slice(0, eq).trim();
        let val = line.slice(eq + 1).trim();
        if ((val.startsWith("\"") && val.endsWith("\"")) || (val.startsWith("'") && val.endsWith("'"))) {
            val = val.slice(1, -1);
        }
        if (!(key in process.env)) {
            process.env[key] = val;
        }
    }
}

loadDotEnv(path.join(__dirname, ".env"));

const MAX_MESSAGE_BYTES = 128 * 1024;
const HEARTBEAT_MS = 30000;
const AUTH_WINDOW_MS = 60000;
const AUTH_MAX_FAILURES = 15;

function timingSafeEquals(a, b) {
    if (typeof a !== "string" || typeof b !== "string") return false;
    const bufA = Buffer.from(a, "utf8");
    const bufB = Buffer.from(b, "utf8");
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
}

function getClientIp(req) {
    const cf = req.headers["cf-connecting-ip"];
    if (typeof cf === "string" && cf.trim()) return cf.trim();
    const xff = req.headers["x-forwarded-for"];
    if (typeof xff === "string" && xff.trim()) return xff.split(",")[0].trim();
    return (req.socket && req.socket.remoteAddress) || "unknown";
}

function extractToken(req) {
    const auth = req.headers.authorization;
    if (typeof auth === "string" && auth.toLowerCase().startsWith("bearer ")) {
        return auth.slice(7).trim();
    }
    try {
        const url = new URL(req.url, "http://localhost");
        const queryToken = url.searchParams.get("token");
        if (queryToken) return queryToken.trim();
    } catch {
        // Ignore malformed URL
    }
    return "";
}

function sanitizeString(value, maxLen = 128) {
    if (typeof value !== "string") return "";
    return value.replace(/[\u0000-\u001F\u007F]/g, "").trim().slice(0, maxLen);
}

function generateVerifyCode() {
    return String(crypto.randomInt(100000, 999999));
}

function sendJson(ws, payload) {
    if (!ws || ws.readyState !== 1) return false;
    try {
        ws.send(JSON.stringify(payload));
        return true;
    } catch {
        return false;
    }
}

function createSignalServer(options = {}) {
    const host = options.host || process.env.HOST || "127.0.0.1";
    const port = Number(options.port !== undefined ? options.port : (process.env.PORT || 8090));
    const secret = options.secret !== undefined ? options.secret : (process.env.SIGNAL_SECRET || "");
    const maxConnections = Number(options.maxConnections || process.env.MAX_CONNECTIONS || 10);
    const approvalTimeoutMs = Number(options.approvalTimeoutMs || process.env.APPROVAL_TIMEOUT_MS || 60000);

    if (!secret || secret.length < 16) {
        throw new Error("SIGNAL_SECRET must be set and at least 16 characters long.");
    }

    const authFailures = new Map();
    const clients = new Set();
    let activePc = null;
    const phonesById = new Map();
    const pendingRequests = new Map();
    const approvedSessions = new Map(); // sessionId -> { phoneWs, pcWs, deviceId }

    function isRateLimited(ip) {
        const now = Date.now();
        const entry = authFailures.get(ip);
        if (!entry) return false;
        if (now - entry.windowStart > AUTH_WINDOW_MS) {
            authFailures.delete(ip);
            return false;
        }
        return entry.count >= AUTH_MAX_FAILURES;
    }

    function recordAuthFailure(ip) {
        const now = Date.now();
        const entry = authFailures.get(ip);
        if (!entry || now - entry.windowStart > AUTH_WINDOW_MS) {
            authFailures.set(ip, { count: 1, windowStart: now });
        } else {
            entry.count += 1;
        }
    }

    const server = http.createServer((req, res) => {
        const url = new URL(req.url, "http://localhost");
        if (req.method === "GET" && url.pathname === "/health") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({
                ok: true,
                pcOnline: Boolean(activePc && activePc.readyState === 1),
                phonesConnected: phonesById.size
            }));
            return;
        }
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Not found" }));
    });

    const wss = new WebSocketServer({
        noServer: true,
        maxPayload: MAX_MESSAGE_BYTES
    });

    server.on("upgrade", (req, socket, head) => {
        const ip = getClientIp(req);
        const url = new URL(req.url, "http://localhost");

        if (url.pathname !== "/ws") {
            socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
            socket.destroy();
            return;
        }

        if (isRateLimited(ip)) {
            socket.write("HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n");
            socket.destroy();
            return;
        }

        const token = extractToken(req);
        if (!timingSafeEquals(token, secret)) {
            recordAuthFailure(ip);
            socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
            socket.destroy();
            return;
        }

        if (clients.size >= maxConnections) {
            socket.write("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
            socket.destroy();
            return;
        }

        wss.handleUpgrade(req, socket, head, (ws) => {
            ws.meta = {
                ip,
                role: null,
                deviceId: null,
                deviceName: null,
                sessionId: null,
                isAlive: true
            };
            wss.emit("connection", ws, req);
        });
    });

    function cleanupSession(sessionId, reason) {
        const session = approvedSessions.get(sessionId);
        if (!session) return;
        approvedSessions.delete(sessionId);
        if (session.phoneWs && session.phoneWs.meta.sessionId === sessionId) {
            session.phoneWs.meta.sessionId = null;
            sendJson(session.phoneWs, { type: "session_ended", sessionId, reason });
        }
        if (session.pcWs && session.pcWs.meta.sessionId === sessionId) {
            session.pcWs.meta.sessionId = null;
            sendJson(session.pcWs, { type: "session_ended", sessionId, reason });
        }
    }

    function cleanupPendingForWs(ws) {
        for (const [reqId, pending] of pendingRequests.entries()) {
            if (pending.phoneWs === ws || pending.pcWs === ws) {
                clearTimeout(pending.timer);
                pendingRequests.delete(reqId);
                const other = pending.phoneWs === ws ? pending.pcWs : pending.phoneWs;
                sendJson(other, {
                    type: "connect_cancelled",
                    requestId: reqId,
                    reason: "peer_disconnected"
                });
            }
        }
    }

    wss.on("connection", (ws) => {
        clients.add(ws);

        ws.on("pong", () => {
            ws.meta.isAlive = true;
        });

        ws.on("message", (raw) => {
            let msg;
            try {
                msg = JSON.parse(raw.toString("utf8"));
            } catch {
                sendJson(ws, { type: "error", code: "INVALID_JSON" });
                return;
            }
            if (!msg || typeof msg !== "object" || typeof msg.type !== "string") {
                sendJson(ws, { type: "error", code: "INVALID_MESSAGE" });
                return;
            }

            switch (msg.type) {
                case "ping": {
                    sendJson(ws, { type: "pong", ts: Date.now() });
                    break;
                }

                case "register": {
                    const role = msg.role === "pc" || msg.role === "phone" ? msg.role : null;
                    const deviceId = sanitizeString(msg.deviceId, 64);
                    const deviceName = sanitizeString(msg.deviceName, 64) || (role === "pc" ? "PC" : "Android");

                    if (!role || !deviceId) {
                        sendJson(ws, { type: "error", code: "INVALID_REGISTER" });
                        return;
                    }

                    ws.meta.role = role;
                    ws.meta.deviceId = deviceId;
                    ws.meta.deviceName = deviceName;

                    if (role === "pc") {
                        if (activePc && activePc !== ws) {
                            sendJson(activePc, { type: "replaced", reason: "new_pc_registered" });
                            try { activePc.close(4001, "Replaced"); } catch { /* ignore */ }
                        }
                        activePc = ws;
                        sendJson(ws, { type: "registered", role: "pc", deviceId });
                        for (const phoneWs of phonesById.values()) {
                            sendJson(phoneWs, { type: "pc_status", online: true });
                        }
                    } else {
                        const prev = phonesById.get(deviceId);
                        if (prev && prev !== ws) {
                            try { prev.close(4001, "Replaced"); } catch { /* ignore */ }
                        }
                        phonesById.set(deviceId, ws);
                        sendJson(ws, {
                            type: "registered",
                            role: "phone",
                            deviceId,
                            pcOnline: Boolean(activePc && activePc.readyState === 1)
                        });
                    }
                    break;
                }

                case "connect_request": {
                    if (ws.meta.role !== "phone") {
                        sendJson(ws, { type: "error", code: "PHONE_ONLY" });
                        return;
                    }
                    if (!activePc || activePc.readyState !== 1) {
                        sendJson(ws, { type: "connect_denied", reason: "pc_offline" });
                        return;
                    }

                    const requestId = crypto.randomUUID();
                    const verifyCode = generateVerifyCode();
                    const mode = (msg.mode === "control_only" || msg.mode === "pc_to_phone")
                        ? msg.mode
                        : "audio_and_control";

                    const timer = setTimeout(() => {
                        if (!pendingRequests.has(requestId)) return;
                        pendingRequests.delete(requestId);
                        sendJson(ws, { type: "connect_denied", requestId, reason: "approval_timeout" });
                        sendJson(activePc, { type: "connect_cancelled", requestId, reason: "approval_timeout" });
                    }, approvalTimeoutMs);

                    pendingRequests.set(requestId, {
                        requestId,
                        phoneWs: ws,
                        pcWs: activePc,
                        deviceId: ws.meta.deviceId,
                        deviceName: ws.meta.deviceName,
                        verifyCode,
                        mode,
                        timer
                    });

                    sendJson(ws, {
                        type: "connect_pending",
                        requestId,
                        verifyCode
                    });

                    sendJson(activePc, {
                        type: "connect_request",
                        requestId,
                        deviceId: ws.meta.deviceId,
                        deviceName: ws.meta.deviceName,
                        remoteIp: ws.meta.ip,
                        verifyCode,
                        mode
                    });
                    break;
                }

                case "connect_decision": {
                    if (ws.meta.role !== "pc") {
                        sendJson(ws, { type: "error", code: "PC_ONLY" });
                        return;
                    }
                    const requestId = sanitizeString(msg.requestId, 64);
                    const pending = pendingRequests.get(requestId);
                    if (!pending || pending.pcWs !== ws) {
                        sendJson(ws, { type: "error", code: "UNKNOWN_REQUEST" });
                        return;
                    }

                    clearTimeout(pending.timer);
                    pendingRequests.delete(requestId);

                    if (!msg.approved) {
                        sendJson(pending.phoneWs, {
                            type: "connect_denied",
                            requestId,
                            reason: sanitizeString(msg.reason, 64) || "rejected_by_pc"
                        });
                        return;
                    }

                    // End any previous active session on PC or phone
                    if (ws.meta.sessionId) cleanupSession(ws.meta.sessionId, "replaced");
                    if (pending.phoneWs.meta.sessionId) cleanupSession(pending.phoneWs.meta.sessionId, "replaced");

                    const sessionId = crypto.randomUUID();
                    approvedSessions.set(sessionId, {
                        sessionId,
                        phoneWs: pending.phoneWs,
                        pcWs: ws,
                        deviceId: pending.deviceId
                    });
                    ws.meta.sessionId = sessionId;
                    pending.phoneWs.meta.sessionId = sessionId;

                    sendJson(pending.phoneWs, {
                        type: "connect_approved",
                        requestId,
                        sessionId
                    });
                    sendJson(ws, {
                        type: "session_ready",
                        requestId,
                        sessionId,
                        deviceId: pending.deviceId,
                        deviceName: pending.deviceName,
                        mode: pending.mode
                    });
                    break;
                }

                case "webrtc_offer":
                case "webrtc_answer":
                case "webrtc_ice":
                case "relay_control":
                case "relay_audio": {
                    const sessionId = sanitizeString(msg.sessionId, 64) || ws.meta.sessionId;
                    const session = approvedSessions.get(sessionId);
                    if (!session || (session.phoneWs !== ws && session.pcWs !== ws)) {
                        sendJson(ws, { type: "error", code: "UNAUTHORIZED_SESSION" });
                        return;
                    }

                    const target = session.phoneWs === ws ? session.pcWs : session.phoneWs;
                    // Backpressure guard for CGNAT audio relay: drop audio frame if peer socket is congested
                    if (msg.type === "relay_audio" && target.bufferedAmount > 96 * 1024) {
                        return;
                    }
                    sendJson(target, {
                        type: msg.type,
                        sessionId,
                        payload: msg.payload
                    });
                    break;
                }

                case "session_end": {
                    const sessionId = sanitizeString(msg.sessionId, 64) || ws.meta.sessionId;
                    if (sessionId) cleanupSession(sessionId, "closed_by_peer");
                    break;
                }

                default:
                    sendJson(ws, { type: "error", code: "UNKNOWN_TYPE" });
                    break;
            }
        });

        ws.on("close", () => {
            clients.delete(ws);
            cleanupPendingForWs(ws);
            if (ws.meta.sessionId) {
                cleanupSession(ws.meta.sessionId, "peer_disconnected");
            }
            if (ws.meta.role === "pc" && activePc === ws) {
                activePc = null;
                for (const phoneWs of phonesById.values()) {
                    sendJson(phoneWs, { type: "pc_status", online: false });
                }
            }
            if (ws.meta.role === "phone" && ws.meta.deviceId && phonesById.get(ws.meta.deviceId) === ws) {
                phonesById.delete(ws.meta.deviceId);
            }
        });
    });

    const heartbeat = setInterval(() => {
        for (const ws of clients) {
            if (!ws.meta.isAlive) {
                try { ws.terminate(); } catch { /* ignore */ }
                continue;
            }
            ws.meta.isAlive = false;
            try { ws.ping(); } catch { /* ignore */ }
        }
    }, HEARTBEAT_MS);
    heartbeat.unref();

    return {
        server,
        wss,
        start() {
            return new Promise((resolve) => {
                server.listen(port, host, () => {
                    const addr = server.address();
                    resolve({ host: addr.address, port: addr.port });
                });
            });
        },
        stop() {
            clearInterval(heartbeat);
            for (const pending of pendingRequests.values()) {
                clearTimeout(pending.timer);
            }
            pendingRequests.clear();
            approvedSessions.clear();
            for (const ws of clients) {
                try { ws.close(1001, "Server shutting down"); } catch { /* ignore */ }
            }
            clients.clear();
            return new Promise((resolve) => {
                wss.close(() => server.close(resolve));
            });
        }
    };
}

if (require.main === module) {
    const instance = createSignalServer();
    instance.start().then(({ host, port }) => {
        console.log(`[StormLink Signal] Listening on http://${host}:${port} (WS /ws, health /health)`);
    }).catch((err) => {
        console.error("[StormLink Signal] Startup failed:", err.message);
        process.exit(1);
    });

    const shutdown = () => {
        instance.stop().then(() => process.exit(0));
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
}

module.exports = { createSignalServer };
