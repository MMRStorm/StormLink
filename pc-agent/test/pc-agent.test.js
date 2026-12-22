"use strict";

const assert = require("node:assert/strict");
const dgram = require("node:dgram");
const WebSocket = require("ws");
const { encodeStereoPacket, decodeStereoPacket, parseAudioPacketHeader, CODEC_ADPCM, CODEC_OPUS } = require("../src/adpcm");
const { LocalDiscordApiServer, classifyMusicSource } = require("../src/local-api");
const { LanDiscoveryAndSignalServer, DISCOVER_MAGIC } = require("../src/lan-server");

async function testAdpcmCodec() {
    const sampleRate = 48000;
    const samplesPerCh = 960; // 20 ms
    const pcm = new Int16Array(samplesPerCh * 2);

    for (let i = 0; i < samplesPerCh; i++) {
        pcm[i * 2] = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 18000);
        pcm[i * 2 + 1] = Math.round(Math.cos((2 * Math.PI * 880 * i) / sampleRate) * 16000);
    }

    const packet = encodeStereoPacket(pcm, 42, sampleRate);
    assert.equal(packet.byteLength, 20 + samplesPerCh, "Packet must be 980 bytes (fits single MTU)");

    const decoded = decodeStereoPacket(packet);
    assert.ok(decoded, "Decoded packet should not be null");
    assert.equal(decoded.seq, 42);
    assert.equal(decoded.sampleRate, sampleRate);
    assert.equal(decoded.samplesPerChannel, samplesPerCh);

    // Verify low distortion (SNR > 25 dB for IMA-ADPCM)
    let sigPower = 0;
    let errPower = 0;
    for (let i = 0; i < samplesPerCh; i++) {
        const origL = pcm[i * 2] / 32768;
        const origR = pcm[i * 2 + 1] / 32768;
        sigPower += origL * origL + origR * origR;
        const eL = origL - decoded.left[i];
        const eR = origR - decoded.right[i];
        errPower += eL * eL + eR * eR;
    }
    const snrDb = 10 * Math.log10(sigPower / Math.max(errPower, 1e-12));
    assert.ok(snrDb > 25, `Expected SNR > 25 dB, got ${snrDb.toFixed(1)} dB`);
    const header = parseAudioPacketHeader(packet);
    assert.equal(header.codec, CODEC_ADPCM);
    assert.equal(header.seq, 42);
    const opusFake = new Uint8Array(packet);
    opusFake[11] = CODEC_OPUS;
    assert.equal(parseAudioPacketHeader(opusFake).codec, CODEC_OPUS);
    console.log(`[PASS] IMA-ADPCM 48kHz stereo round-trip (980B packet, SNR=${snrDb.toFixed(1)} dB) + header codec flag`);
}

async function testLocalApi() {
    const receivedCommands = [];
    const api = new LocalDiscordApiServer({
        host: "127.0.0.1",
        port: 0,
        onCommand: (cmd) => receivedCommands.push(cmd)
    });
    const { port } = await api.start();
    const base = `http://127.0.0.1:${port}`;

    // 1. Offline -> 204
    const r204 = await fetch(`${base}/api/v1/song`);
    assert.equal(r204.status, 204);

    // 2. Push media state + cover
    const fakeJpeg = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10]);
    api.updateMediaState({
        song: {
            title: "Midnight City",
            artist: "M83",
            album: "Hurry Up, We're Dreaming",
            songDuration: 243,
            elapsedSeconds: 30,
            isPaused: false
        },
        coverBase64: fakeJpeg.toString("base64"),
        volume: 75,
        isMuted: false
    });

    const song = await fetch(`${base}/api/v1/song`).then((r) => r.json());
    assert.equal(song.title, "Midnight City");
    assert.equal(song.artist, "M83");
    assert.ok(song.imageSrc.startsWith(`${base}/api/v1/cover?v=`));

    const coverRes = await fetch(song.imageSrc);
    assert.equal(coverRes.status, 200);
    const coverBytes = Buffer.from(await coverRes.arrayBuffer());
    assert.deepEqual(coverBytes, fakeJpeg);

    // 3. Commands forwarded
    await fetch(`${base}/api/v1/toggle-play`, { method: "POST" });
    await fetch(`${base}/api/v1/seek-to`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ seconds: 90 })
    });
    await fetch(`${base}/api/v1/volume`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ volume: 55 })
    });
    assert.equal(receivedCommands.length, 3);
    assert.equal(receivedCommands[0].action, "toggle-play");
    assert.equal(receivedCommands[1].seconds, 90);
    assert.equal(receivedCommands[2].volume, 55);

    // 3b. Like / Shuffle / Repeat + Queue / Search endpoints
    await fetch(`${base}/api/v1/like`, { method: "POST" });
    await fetch(`${base}/api/v1/shuffle`, { method: "POST" });
    await fetch(`${base}/api/v1/switch-repeat`, { method: "POST" });
    api.updateMediaState({
        song: { title: "Midnight City", artist: "M83", sourceApp: "YouTube Music", isMusicPlayer: true },
        queue: [{ id: 101, title: "Outro", artist: "M83" }, { id: 102, title: "Wait", artist: "M83" }]
    });
    const likeRes = await fetch(`${base}/api/v1/like-state`).then((r) => r.json());
    const shuffleRes = await fetch(`${base}/api/v1/shuffle`).then((r) => r.json());
    const repeatRes = await fetch(`${base}/api/v1/repeat-mode`).then((r) => r.json());
    const queueRes = await fetch(`${base}/api/v1/queue`).then((r) => r.json());
    await fetch(`${base}/api/v1/play-queue-item`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: 101 })
    });
    await fetch(`${base}/api/v1/play-search`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: "Synthwave" })
    });
    assert.equal(likeRes.state, "LIKE");
    assert.equal(shuffleRes.state, true);
    assert.equal(repeatRes.mode, "ALL");
    assert.equal(queueRes.items.length, 2);
    assert.equal(queueRes.items[0].title, "Outro");
    assert.ok(receivedCommands.some((c) => c.action === "play-queue-item" && c.id === 101));
    assert.ok(receivedCommands.some((c) => c.action === "play-search" && c.query === "Synthwave"));
    const songWithMeta = await fetch(`${base}/api/v1/song`).then((r) => r.json());
    assert.equal(songWithMeta.sourceApp, "YouTube Music");
    assert.equal(songWithMeta.isMusicPlayer, true);

    // 3c. Modded/patched music apps classified accurately while TikTok / YouTube Video stay blocked
    const morphe = classifyMusicSource("app.morphe.android.apps.youtube.music", "Music", false);
    assert.equal(morphe.isMusicPlayer, true);
    assert.equal(morphe.sourceApp, "YouTube Music");
    const customYtm = classifyMusicSource("app.custom.android.apps.youtube.music", "", false);
    assert.equal(customYtm.isMusicPlayer, true);
    assert.equal(customYtm.sourceApp, "YouTube Music");
    const tiktok = classifyMusicSource("com.zhiliaoapp.musically", "TikTok", false);
    assert.equal(tiktok.isMusicPlayer, false);
    const ytVideo = classifyMusicSource("app.revanced.android.youtube", "YouTube", false);
    assert.equal(ytVideo.isMusicPlayer, false);

    // Ensure updateMediaState overrides stale v2.1.0 isMusicPlayer=false for modded YTM
    api.updateMediaState({
        song: {
            title: "Test Modded",
            artist: "Artist",
            sourcePackage: "app.morphe.android.apps.youtube.music",
            sourceApp: "Music",
            isMusicPlayer: false
        }
    });
    const moddedSong = await fetch(`${base}/api/v1/song`).then((r) => r.json());
    assert.equal(moddedSong.isMusicPlayer, true);
    assert.equal(moddedSong.sourceApp, "YouTube Music");

    // Restore original song for subsequent WS assertion
    api.updateMediaState({
        song: {
            title: "Midnight City",
            artist: "M83",
            album: "Hurry Up, We're Dreaming",
            songDuration: 243,
            elapsedSeconds: 30,
            isPaused: false
        }
    });

    // 4. WebSocket PLAYER_INFO
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/v1/ws`);
    const info = await new Promise((resolve) => {
        ws.once("message", (d) => resolve(JSON.parse(d.toString("utf8"))));
    });
    assert.equal(info.type, "PLAYER_INFO");
    assert.equal(info.song.title, "Midnight City");
    ws.close();

    await api.stop();
    console.log("[PASS] LocalDiscordApiServer (/api/v1/song, /cover, commands, /ws)");
}

async function testLanServer() {
    const secret = "lan-secret-1234567890-abcdef";
    const pcEvents = [];
    const lan = new LanDiscoveryAndSignalServer({
        host: "127.0.0.1",
        port: 0,
        deviceName: "Test-PC",
        secret,
        onSignalMessage: (msg) => {
            pcEvents.push(msg);
            if (msg.type === "connect_request") {
                lan.sendFromPc({ type: "connect_decision", requestId: msg.requestId, approved: true });
            }
        }
    });
    const { port } = await lan.start();

    // 1. UDP discovery reply
    const udpReply = await new Promise((resolve, reject) => {
        const client = dgram.createSocket("udp4");
        const t = setTimeout(() => { client.close(); reject(new Error("UDP timeout")); }, 2000);
        client.once("message", (buf) => {
            clearTimeout(t);
            client.close();
            resolve(JSON.parse(buf.toString("utf8")));
        });
        const pkt = Buffer.from(DISCOVER_MAGIC, "utf8");
        client.send(pkt, port, "127.0.0.1");
    });
    assert.equal(udpReply.service, "stormlink");
    assert.equal(udpReply.wsPort, port);

    // 2. Direct WS register + connect_request + auto-approve + relay_control
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(secret)}`);
    await new Promise((r) => ws.once("open", r));
    ws.send(JSON.stringify({ type: "register", role: "phone", deviceId: "p-lan", deviceName: "Android Phone" }));
    const reg = await new Promise((r) => ws.once("message", (d) => r(JSON.parse(d.toString("utf8")))));
    assert.equal(reg.transport, "lan");

    const approvedPromise = new Promise((resolve) => {
        ws.on("message", (d) => {
            const m = JSON.parse(d.toString("utf8"));
            if (m.type === "connect_approved") resolve(m);
        });
    });
    ws.send(JSON.stringify({ type: "connect_request", mode: "pc_to_phone" }));
    const approved = await approvedPromise;
    ws.send(JSON.stringify({ type: "relay_control", sessionId: approved.sessionId, payload: { type: "media_state", volume: 50 } }));
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(pcEvents.some((e) => e.type === "relay_control" && e.payload.volume === 50));
    assert.ok(pcEvents.some((e) => e.type === "connect_request" && e.mode === "pc_to_phone"));

    ws.close();
    await lan.stop();
    console.log("[PASS] LanDiscoveryAndSignalServer (UDP discovery + WS direct + relay)");
}

(async () => {
    await testAdpcmCodec();
    await testLocalApi();
    await testLanServer();
})().catch((err) => {
    console.error("[FAIL]", err);
    process.exit(1);
});
