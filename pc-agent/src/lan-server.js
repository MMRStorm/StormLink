"use strict";

const crypto = require("node:crypto");
const dgram = require("node:dgram");
const http = require("node:http");
const { WebSocketServer } = require("ws");

const DISCOVER_MAGIC = "STORMLINK_DISCOVER";
const MAX_MESSAGE_BYTES = 128 * 1024;

function timingSafeEquals(a, b) {
    if (typeof a !== "string" || typeof b !== "string") return false;
    const bufA = Buffer.from(a, "utf8");
    const bufB = Buffer.from(b, "utf8");
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
}

function extractToken(req) {
    const auth = req.headers.authorization;
    if (typeof auth === "string" && auth.toLowerCase().startsWith("bearer ")) {
        return auth.slice(7).trim();
    }
    try {
        const url = new URL(req.url, "http://localhost");
        return (url.searchParams.get("token") || "").trim();
    } catch {
        return "";
    }
}

function sanitizeString(value, maxLen = 128) {
    if (typeof value !== "string") return "";
    return value.replace(/[\u0000-\u001F\u007F]/g, "").trim().slice(0, maxLen);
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

/**
 * Direct LAN UDP discovery + authenticated WebSocket signaling server.
 * Allows Android phones on the same Wi-Fi to connect straight to the PC
 * without requiring Internet or a remote signaling server.
 */
class LanDiscoveryAndSignalServer {
    constructor(options = {}) {
        this.host = options.host || "0.0.0.0";
        this.port = options.port !== undefined ? Number(options.port) : 26539;
        this.deviceName = sanitizeString(options.deviceName, 64) || "StormLink-PC";
        this.secret = typeof options.secret === "string" ? options.secret.trim() : "";
        this.approvalTimeoutMs = Number(options.approvalTimeoutMs || 60000);
        this.onSignalMessage = typeof options.onSignalMessage === "function" ? options.onSignalMessage : () => {};

        this.httpServer = null;
        this.wss = null;
        this.udpSocket = null;
        this.phonesByWs = new Map();
        this.pendingRequests = new Map();
        this.sessions = new Map();
    }

    setSecret(secret) {
        this.secret = typeof secret === "string" ? secret.trim() : "";
    }

    sendFromPc(msg) {
        if (!msg || typeof msg !== "object" || typeof msg.type !== "string") return;

        switch (msg.type) {
            case "connect_decision": {
                const requestId = sanitizeString(msg.requestId, 64);
                const pending = this.pendingRequests.get(requestId);
                if (!pending) return;

                clearTimeout(pending.timer);
                this.pendingRequests.delete(requestId);

                if (!msg.approved) {
                    sendJson(pending.ws, {
                        type: "connect_denied",
                        requestId,
                        reason: sanitizeString(msg.reason, 64) || "rejected_by_pc"
                    });
                    return;
                }

                // Close any previous LAN session
                for (const [oldSid, oldSession] of this.sessions.entries()) {
                    this.sessions.delete(oldSid);
                    sendJson(oldSession.ws, { type: "session_ended", sessionId: oldSid, reason: "replaced" });
                }

                const sessionId = crypto.randomUUID();
                this.sessions.set(sessionId, {
                    sessionId,
                    ws: pending.ws,
                    deviceId: pending.deviceId,
                    deviceName: pending.deviceName
                });
                pending.ws.meta.sessionId = sessionId;

                sendJson(pending.ws, {
                    type: "connect_approved",
                    requestId,
                    sessionId
                });
                this.onSignalMessage({
                    type: "session_ready",
                    requestId,
                    sessionId,
                    deviceId: pending.deviceId,
                    deviceName: pending.deviceName,
                    mode: pending.mode
                });
                break;
            }

            case "webrtc_answer":
            case "webrtc_ice":
            case "relay_control":
            case "relay_audio": {
                const sessionId = sanitizeString(msg.sessionId, 64);
                const session = this.sessions.get(sessionId);
                if (!session) return;
                sendJson(session.ws, {
                    type: msg.type,
                    sessionId,
                    payload: msg.payload
                });
                break;
            }

            case "session_end": {
                const sessionId = sanitizeString(msg.sessionId, 64);
                const session = this.sessions.get(sessionId);
                if (!session) return;
                this.sessions.delete(sessionId);
                session.ws.meta.sessionId = null;
                sendJson(session.ws, { type: "session_ended", sessionId, reason: "closed_by_pc" });
                break;
            }

            default:
                break;
        }
    }

    async start() {
        if (this.httpServer) return { host: this.host, port: this.port };

        this.httpServer = http.createServer((req, res) => {
            const url = new URL(req.url, "http://localhost");
            if (req.method === "GET" && url.pathname === "/health") {
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ ok: true, mode: "lan", service: "stormlink", version: "2.2.0" }));
                return;
            }
            res.writeHead(404);
            res.end();
        });

        this.wss = new WebSocketServer({
            noServer: true,
            maxPayload: MAX_MESSAGE_BYTES
        });

        this.httpServer.on("upgrade", (req, socket, head) => {
            const url = new URL(req.url, "http://localhost");
            if (url.pathname !== "/ws") {
                socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
                socket.destroy();
                return;
            }

            const token = extractToken(req);
            if (!this.secret || !timingSafeEquals(token, this.secret)) {
                socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
                socket.destroy();
                return;
            }

            this.wss.handleUpgrade(req, socket, head, (ws) => {
                ws.meta = {
                    ip: (req.socket && req.socket.remoteAddress) || "lan",
                    deviceId: null,
                    deviceName: "Android",
                    sessionId: null
                };
                this.wss.emit("connection", ws, req);
            });
        });

        this.wss.on("connection", (ws) => {
            this.phonesByWs.set(ws, ws.meta);

            ws.on("message", (raw) => {
                let msg;
                try {
                    msg = JSON.parse(raw.toString("utf8"));
                } catch {
                    return;
                }
                if (!msg || typeof msg !== "object" || typeof msg.type !== "string") return;

                switch (msg.type) {
                    case "ping":
                        sendJson(ws, { type: "pong", ts: Date.now() });
                        break;

                    case "register": {
                        if (msg.role !== "phone") {
                            sendJson(ws, { type: "error", code: "PHONE_ONLY" });
                            return;
                        }
                        const deviceId = sanitizeString(msg.deviceId, 64);
                        const deviceName = sanitizeString(msg.deviceName, 64) || "Android";
                        if (!deviceId) {
                            sendJson(ws, { type: "error", code: "INVALID_REGISTER" });
                            return;
                        }
                        ws.meta.deviceId = deviceId;
                        ws.meta.deviceName = deviceName;
                        sendJson(ws, {
                            type: "registered",
                            role: "phone",
                            deviceId,
                            pcOnline: true,
                            transport: "lan"
                        });
                        break;
                    }

                    case "connect_request": {
                        if (!ws.meta.deviceId) {
                            sendJson(ws, { type: "error", code: "NOT_REGISTERED" });
                            return;
                        }
                        const requestId = crypto.randomUUID();
                        const verifyCode = String(crypto.randomInt(100000, 999999));
                        const mode = (msg.mode === "control_only" || msg.mode === "pc_to_phone")
                            ? msg.mode
                            : "audio_and_control";

                        const timer = setTimeout(() => {
                            if (!this.pendingRequests.has(requestId)) return;
                            this.pendingRequests.delete(requestId);
                            sendJson(ws, { type: "connect_denied", requestId, reason: "approval_timeout" });
                            this.onSignalMessage({
                                type: "connect_cancelled",
                                requestId,
                                reason: "approval_timeout"
                            });
                        }, this.approvalTimeoutMs);

                        this.pendingRequests.set(requestId, {
                            requestId,
                            ws,
                            deviceId: ws.meta.deviceId,
                            deviceName: ws.meta.deviceName,
                            verifyCode,
                            mode,
                            timer
                        });

                        sendJson(ws, { type: "connect_pending", requestId, verifyCode });
                        this.onSignalMessage({
                            type: "connect_request",
                            requestId,
                            deviceId: ws.meta.deviceId,
                            deviceName: ws.meta.deviceName,
                            remoteIp: `${ws.meta.ip} (LAN)`,
                            verifyCode,
                            mode
                        });
                        break;
                    }

                    case "webrtc_offer":
                    case "webrtc_ice":
                    case "relay_control":
                    case "relay_audio": {
                        const sessionId = sanitizeString(msg.sessionId, 64) || ws.meta.sessionId;
                        const session = this.sessions.get(sessionId);
                        if (!session || session.ws !== ws) return;
                        this.onSignalMessage({
                            type: msg.type,
                            sessionId,
                            payload: msg.payload
                        });
                        break;
                    }

                    case "session_end": {
                        const sessionId = sanitizeString(msg.sessionId, 64) || ws.meta.sessionId;
                        if (sessionId && this.sessions.has(sessionId)) {
                            this.sessions.delete(sessionId);
                            ws.meta.sessionId = null;
                            this.onSignalMessage({
                                type: "session_ended",
                                sessionId,
                                reason: "closed_by_peer"
                            });
                        }
                        break;
                    }

                    default:
                        break;
                }
            });

            ws.on("close", () => {
                this.phonesByWs.delete(ws);
                for (const [reqId, pending] of this.pendingRequests.entries()) {
                    if (pending.ws === ws) {
                        clearTimeout(pending.timer);
                        this.pendingRequests.delete(reqId);
                        this.onSignalMessage({
                            type: "connect_cancelled",
                            requestId: reqId,
                            reason: "peer_disconnected"
                        });
                    }
                }
                if (ws.meta.sessionId && this.sessions.has(ws.meta.sessionId)) {
                    const sid = ws.meta.sessionId;
                    this.sessions.delete(sid);
                    this.onSignalMessage({
                        type: "session_ended",
                        sessionId: sid,
                        reason: "peer_disconnected"
                    });
                }
            });
        });

        await new Promise((resolve, reject) => {
            this.httpServer.once("error", reject);
            this.httpServer.listen(this.port, this.host, () => {
                const addr = this.httpServer.address();
                this.port = addr.port;
                resolve();
            });
        });

        try {
            this.udpSocket = dgram.createSocket({ type: "udp4", reuseAddr: true });
            this.udpSocket.on("message", (buf, rinfo) => {
                const text = buf.toString("utf8").trim();
                if (text !== DISCOVER_MAGIC) return;
                if (!this.secret) return;
                const reply = Buffer.from(JSON.stringify({
                    service: "stormlink",
                    wsPort: this.port,
                    deviceName: this.deviceName,
                    version: "2.2.0"
                }), "utf8");
                this.udpSocket.send(reply, 0, reply.length, rinfo.port, rinfo.address, () => {});
            });
            this.udpSocket.on("error", () => {});
            await new Promise((resolve) => {
                this.udpSocket.bind(this.port, this.host, () => resolve());
            });
        } catch {
            // UDP discovery is optional if port busy
        }

        return { host: this.host, port: this.port };
    }

    stop() {
        for (const pending of this.pendingRequests.values()) {
            clearTimeout(pending.timer);
        }
        this.pendingRequests.clear();
        this.sessions.clear();
        for (const ws of this.phonesByWs.keys()) {
            try { ws.close(1001, "Server shutting down"); } catch { /* ignore */ }
        }
        this.phonesByWs.clear();

        if (this.udpSocket) {
            try { this.udpSocket.close(); } catch { /* ignore */ }
            this.udpSocket = null;
        }

        if (!this.httpServer) return Promise.resolve();
        const srv = this.httpServer;
        const wss = this.wss;
        this.httpServer = null;
        this.wss = null;
        return new Promise((resolve) => {
            if (wss) wss.close(() => srv.close(resolve));
            else srv.close(resolve);
        });
    }
}

module.exports = { LanDiscoveryAndSignalServer, DISCOVER_MAGIC };
