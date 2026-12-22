"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const dgram = require("node:dgram");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const WebSocket = require("ws");
const { encodeStereoPacket, decodeStereoPacket, parseAudioPacketHeader, CODEC_ADPCM, CODEC_OPUS } = require("../src/adpcm");
const { LocalDiscordApiServer, classifyMusicSource } = require("../src/local-api");
const { LanDiscoveryAndSignalServer, DISCOVER_MAGIC } = require("../src/lan-server");
const {
    isNewerVersion,
    isAllowedDownloadUrl,
    isAllowedReleasePageUrl,
    sanitizeExeAssetName,
    checkLatestRelease,
    downloadAssetToFile,
    syncBetterDiscordPlugin,
    buildPortableUpdateScript
} = require("../src/pc-updater");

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

async function testPcUpdater() {
    // 1. Semver checks
    assert.equal(isNewerVersion("2.3.0", "2.2.0"), true);
    assert.equal(isNewerVersion("v2.3.0", "2.2.9"), true);
    assert.equal(isNewerVersion("2.2.0", "2.2.0"), false);
    assert.equal(isNewerVersion("2.1.9", "2.2.0"), false);
    assert.equal(isNewerVersion("2.2.1", "2.2.0"), true);

    // 2. URL allowlist checks
    assert.equal(isAllowedDownloadUrl("https://github.com/MMRStorm/StormLink/releases/download/v2.3.0/StormLink-PC-v2.3.0-portable.exe"), true);
    assert.equal(isAllowedDownloadUrl("https://objects.githubusercontent.com/some/asset"), true);
    assert.equal(isAllowedDownloadUrl("http://github.com/MMRStorm/StormLink/releases/latest"), false);
    assert.equal(isAllowedDownloadUrl("https://evil.example.com/payload.exe"), false);
    assert.equal(isAllowedReleasePageUrl("https://github.com/MMRStorm/StormLink/releases/tag/v2.3.0"), true);
    assert.equal(isAllowedReleasePageUrl("https://github.com/MMRStorm/StormLink/../../evil/repo"), false);
    assert.equal(isAllowedReleasePageUrl("https://evil.example.com/phish"), false);
    assert.equal(sanitizeExeAssetName("StormLink-PC-v2.4.0-portable.exe"), "StormLink-PC-v2.4.0-portable.exe");
    assert.equal(sanitizeExeAssetName("../../evil.exe"), null);
    assert.equal(sanitizeExeAssetName("evil&whoami.exe"), null);
    assert.equal(sanitizeExeAssetName("not-an-exe.js"), null);

    // 2b. Portable update script must never interpolate paths and must handle UTF-8 + cleanup
    const script = buildPortableUpdateScript();
    assert.ok(script.includes("chcp 65001 >NUL"));
    assert.ok(script.includes("%SL_SRC%") && script.includes("%SL_DST%") && script.includes("%SL_PID%"));
    assert.ok(script.includes("goto cleanup"));
    assert.ok(script.includes("del /f /q \"%~f0\""));

    // 3. Mock GitHub release API + asset download + SHA-256 verify + plugin sync
    const fakeExe = Buffer.alloc(4096, 0x42);
    const exeSha = crypto.createHash("sha256").update(fakeExe).digest("hex");
    const fakePlugin = Buffer.from("\uFEFF/**\n * @name StormLinkControls\n * @version 2.3.0\n */\n" + "x".repeat(1200), "utf8");
    const pluginSha = crypto.createHash("sha256").update(fakePlugin).digest("hex");

    const srv = http.createServer((req, res) => {
        const port = srv.address().port;
        if (req.url === "/releases/latest") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({
                tag_name: "v2.4.0",
                html_url: "https://github.com/MMRStorm/StormLink/releases/tag/v2.4.0",
                body: "- New updater\n- Performance tweaks",
                assets: [
                    {
                        name: "StormLink-PC-v2.4.0-portable.exe",
                        size: fakeExe.length,
                        digest: `sha256:${exeSha}`,
                        browser_download_url: `http://127.0.0.1:${port}/assets/app.exe`
                    },
                    {
                        name: "StormLinkControls.plugin.js",
                        size: fakePlugin.length,
                        digest: `sha256:${pluginSha}`,
                        browser_download_url: `http://127.0.0.1:${port}/assets/plugin.js`
                    }
                ]
            }));
            return;
        }
        if (req.url === "/assets/app.exe") {
            res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": String(fakeExe.length) });
            res.end(fakeExe);
            return;
        }
        if (req.url === "/assets/plugin.js") {
            res.writeHead(200, { "Content-Type": "text/javascript", "Content-Length": String(fakePlugin.length) });
            res.end(fakePlugin);
            return;
        }
        if (req.url === "/assets/redirect-evil") {
            res.writeHead(302, { Location: "http://169.254.169.254/latest/meta-data/" });
            res.end();
            return;
        }
        res.writeHead(404);
        res.end();
    });

    await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const port = srv.address().port;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "stormlink-upd-test-"));

    try {
        const info = await checkLatestRelease("2.3.0", {
            apiUrl: `http://127.0.0.1:${port}/releases/latest`,
            allowLocalhostForTests: true
        });
        assert.equal(info.ok, true);
        assert.equal(info.hasUpdate, true);
        assert.equal(info.latestVersion, "2.4.0");
        assert.equal(info.exeAsset.sha256, exeSha);
        assert.equal(info.pluginAsset.sha256, pluginSha);

        const progressValues = [];
        const exeDest = path.join(tmpDir, "StormLink-PC.exe");
        const dl = await downloadAssetToFile(info.exeAsset.downloadUrl, exeDest, {
            allowLocalhostForTests: true,
            expectedSha256: info.exeAsset.sha256,
            expectedSize: info.exeAsset.size,
            onProgress: (p) => progressValues.push(p.percent)
        });
        assert.equal(dl.sha256, exeSha);
        assert.ok(progressValues.includes(100));
        assert.equal(fs.readFileSync(exeDest).length, fakeExe.length);

        // Tampered SHA-256 must fail and clean up .part file
        const badDest = path.join(tmpDir, "bad.exe");
        await assert.rejects(
            () => downloadAssetToFile(info.exeAsset.downloadUrl, badDest, {
                allowLocalhostForTests: true,
                expectedSha256: "0".repeat(64)
            }),
            /SHA-256/
        );
        assert.equal(fs.existsSync(badDest), false);
        assert.equal(fs.existsSync(`${badDest}.part`), false);

        // Fail-closed: missing expectedSha256 must be rejected
        await assert.rejects(
            () => downloadAssetToFile(info.exeAsset.downloadUrl, badDest, {
                allowLocalhostForTests: true
            }),
            /SHA-256/
        );
        assert.equal(fs.existsSync(badDest), false);

        // Forbidden redirect target must be rejected BEFORE following
        await assert.rejects(
            () => downloadAssetToFile(`http://127.0.0.1:${port}/assets/redirect-evil`, badDest, {
                allowLocalhostForTests: true,
                expectedSha256: exeSha
            }),
            /Redirection/
        );

        // Too-small payload must be rejected
        await assert.rejects(
            () => downloadAssetToFile(info.exeAsset.downloadUrl, badDest, {
                allowLocalhostForTests: true,
                expectedSha256: exeSha,
                minBytes: fakeExe.length + 10
            }),
            /incomplet/
        );
        assert.equal(fs.existsSync(`${badDest}.part`), false);

        // BetterDiscord plugin sync (strips BOM, rejects invalid header)
        const pluginDest = path.join(tmpDir, "StormLinkControls.plugin.js");
        const pRes = await syncBetterDiscordPlugin(info.pluginAsset, pluginDest, {
            allowLocalhostForTests: true
        });
        assert.equal(pRes.updated, true);
        const pluginContent = fs.readFileSync(pluginDest, "utf8");
        assert.ok(pluginContent.includes("@version 2.3.0"));
        assert.ok(!pluginContent.startsWith("\uFEFF"));

        await assert.rejects(
            () => syncBetterDiscordPlugin(
                { downloadUrl: info.exeAsset.downloadUrl, sha256: exeSha, size: fakeExe.length },
                path.join(tmpDir, "bad-plugin.js"),
                { allowLocalhostForTests: true }
            ),
            /En-tête/
        );
        console.log("[PASS] PcUpdater (semver, URL/redirect/name allowlist, fail-closed SHA-256, minBytes, BD plugin sync, safe script)");
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
        await new Promise((resolve) => srv.close(resolve));
    }
}

(async () => {
    await testAdpcmCodec();
    await testLocalApi();
    await testLanServer();
    await testPcUpdater();
})().catch((err) => {
    console.error("[FAIL]", err);
    process.exit(1);
});
