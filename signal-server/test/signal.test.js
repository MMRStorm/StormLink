"use strict";

const assert = require("node:assert/strict");
const WebSocket = require("ws");
const { createSignalServer } = require("../server");

const SECRET = "unit-test-super-secret-token-123456";

function waitForMessage(ws, predicate, timeoutMs = 3000) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            ws.off("message", onMsg);
            reject(new Error("Timed out waiting for WS message"));
        }, timeoutMs);

        function onMsg(raw) {
            const msg = JSON.parse(raw.toString("utf8"));
            if (!predicate || predicate(msg)) {
                clearTimeout(timer);
                ws.off("message", onMsg);
                resolve(msg);
            }
        }
        ws.on("message", onMsg);
    });
}

async function run() {
    const srv = createSignalServer({ host: "127.0.0.1", port: 0, secret: SECRET, approvalTimeoutMs: 5000 });
    const { port } = await srv.start();
    const baseUrl = `http://127.0.0.1:${port}`;
    const wsUrl = `ws://127.0.0.1:${port}/ws`;

    // 1. Health endpoint
    const health = await fetch(`${baseUrl}/health`).then((r) => r.json());
    assert.equal(health.ok, true);
    assert.equal(health.pcOnline, false);

    // 2. Reject invalid token
    await assert.rejects(async () => {
        await new Promise((resolve, reject) => {
            const bad = new WebSocket(`${wsUrl}?token=wrong`);
            bad.once("open", () => { bad.close(); resolve(); });
            bad.once("error", reject);
        });
    });
    console.log("[PASS] Unauthorized WS connection rejected (401)");

    // 3. Connect PC & Phone
    const pc = new WebSocket(wsUrl, { headers: { Authorization: `Bearer ${SECRET}` } });
    const phone = new WebSocket(`${wsUrl}?token=${encodeURIComponent(SECRET)}`);
    await Promise.all([
        new Promise((r) => pc.once("open", r)),
        new Promise((r) => phone.once("open", r))
    ]);

    pc.send(JSON.stringify({ type: "register", role: "pc", deviceId: "pc-main", deviceName: "Test PC" }));
    const pcReg = await waitForMessage(pc, (m) => m.type === "registered");
    assert.equal(pcReg.role, "pc");

    phone.send(JSON.stringify({ type: "register", role: "phone", deviceId: "phone-1", deviceName: "Pixel 9" }));
    const phoneReg = await waitForMessage(phone, (m) => m.type === "registered");
    assert.equal(phoneReg.pcOnline, true);

    // 4. Phone requests connection -> PC gets approval prompt -> approves -> WebRTC SDP/ICE relay
    const pcReqPromise = waitForMessage(pc, (m) => m.type === "connect_request");
    const phonePendingPromise = waitForMessage(phone, (m) => m.type === "connect_pending");
    phone.send(JSON.stringify({ type: "connect_request", mode: "audio_and_control" }));

    const [pcReq, phonePending] = await Promise.all([pcReqPromise, phonePendingPromise]);
    assert.equal(pcReq.deviceName, "Pixel 9");
    assert.equal(pcReq.verifyCode, phonePending.verifyCode);
    assert.match(pcReq.verifyCode, /^\d{6}$/);

    const approvedPromise = waitForMessage(phone, (m) => m.type === "connect_approved");
    const readyPromise = waitForMessage(pc, (m) => m.type === "session_ready");
    pc.send(JSON.stringify({ type: "connect_decision", requestId: pcReq.requestId, approved: true }));
    const [approved, ready] = await Promise.all([approvedPromise, readyPromise]);
    assert.equal(approved.sessionId, ready.sessionId);

    // 5. SDP Offer & ICE candidate relay
    const offerPromise = waitForMessage(pc, (m) => m.type === "webrtc_offer");
    phone.send(JSON.stringify({ type: "webrtc_offer", sessionId: approved.sessionId, payload: { sdp: "v=0...", type: "offer" } }));
    const relayedOffer = await offerPromise;
    assert.equal(relayedOffer.payload.sdp, "v=0...");

    const answerPromise = waitForMessage(phone, (m) => m.type === "webrtc_answer");
    pc.send(JSON.stringify({ type: "webrtc_answer", sessionId: ready.sessionId, payload: { sdp: "v=0-ans", type: "answer" } }));
    const relayedAnswer = await answerPromise;
    assert.equal(relayedAnswer.payload.sdp, "v=0-ans");

    // 6. CGNAT fallback relay_control & relay_audio (only on approved session)
    const relayCtrlPromise = waitForMessage(pc, (m) => m.type === "relay_control");
    phone.send(JSON.stringify({ type: "relay_control", sessionId: approved.sessionId, payload: { type: "media_state", volume: 80 } }));
    const relayedCtrl = await relayCtrlPromise;
    assert.equal(relayedCtrl.payload.volume, 80);

    const relayAudioPromise = waitForMessage(pc, (m) => m.type === "relay_audio");
    phone.send(JSON.stringify({ type: "relay_audio", sessionId: approved.sessionId, payload: "AQID" }));
    const relayedAudio = await relayAudioPromise;
    assert.equal(relayedAudio.payload, "AQID");

    // 7. Bidirectional pc_to_phone mode + PC -> Phone relay_audio
    const pcReq2Promise = waitForMessage(pc, (m) => m.type === "connect_request" && m.mode === "pc_to_phone");
    phone.send(JSON.stringify({ type: "connect_request", mode: "pc_to_phone" }));
    const pcReq2 = await pcReq2Promise;
    assert.equal(pcReq2.mode, "pc_to_phone");

    const approved2Promise = waitForMessage(phone, (m) => m.type === "connect_approved" && m.requestId === pcReq2.requestId);
    pc.send(JSON.stringify({ type: "connect_decision", requestId: pcReq2.requestId, approved: true }));
    const approved2 = await approved2Promise;

    const pcToPhoneAudioPromise = waitForMessage(phone, (m) => m.type === "relay_audio");
    pc.send(JSON.stringify({ type: "relay_audio", sessionId: approved2.sessionId, payload: "BAUG" }));
    const pcToPhoneAudio = await pcToPhoneAudioPromise;
    assert.equal(pcToPhoneAudio.payload, "BAUG");

    pc.close();
    phone.close();
    await srv.stop();
    console.log("[PASS] Full bidirectional signaling, approval code match, pc_to_phone & CGNAT relay");
}

run().catch((err) => {
    console.error("[FAIL]", err);
    process.exit(1);
});
