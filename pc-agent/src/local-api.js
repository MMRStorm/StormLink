"use strict";

const crypto = require("node:crypto");
const http = require("node:http");
const { WebSocketServer } = require("ws");

const NON_MUSIC_PACKAGES = new Set([
    "com.zhiliaoapp.musically",
    "com.zhiliaoapp.musically.go",
    "com.ss.android.ugc.trill",
    "com.ss.android.ugc.aweme",
    "com.google.android.youtube",
    "com.instagram.android",
    "com.facebook.katana",
    "com.facebook.orca",
    "com.snapchat.android",
    "com.twitter.android",
    "com.reddit.frontpage",
    "tv.twitch.android.app",
    "com.kick.mobile",
    "com.netflix.mediaclient",
    "com.disney.disneyplus",
    "com.amazon.avod.thirdpartyclient",
    "com.crunchyroll.crunchyroid",
    "tv.danmaku.bili",
    "com.android.chrome",
    "org.mozilla.firefox",
    "com.brave.browser",
    "com.microsoft.emmx",
    "com.opera.browser",
    "com.sec.android.app.sbrowser",
    "com.discord",
    "org.telegram.messenger",
    "com.whatsapp"
]);

const MUSIC_PACKAGE_PATTERNS = [
    [(s) => s.includes("youtube.music") || s.includes("ytmusic") || s.includes("yt.music"), "YouTube Music"],
    [(s) => s.includes("spotify"), "Spotify"],
    [(s) => s.includes("deezer"), "Deezer"],
    [(s) => s.includes("soundcloud"), "SoundCloud"],
    [(s) => s.includes("apple.android.music"), "Apple Music"],
    [(s) => s.includes("tidal"), "Tidal"],
    [(s) => s.includes("qobuz"), "Qobuz"],
    [(s) => s.includes("metrolist"), "Metrolist"],
    [(s) => s.includes("innertune") || s.includes("zionhuang.music"), "InnerTune"],
    [(s) => s.includes("outertune"), "OuterTune"],
    [(s) => s.includes("rimusic"), "RiMusic"],
    [(s) => s.includes("simpmusic"), "SimpMusic"],
    [(s) => s.includes("vimusic"), "ViMusic"],
    [(s) => s.includes("kreate"), "Kreate"],
    [(s) => s.includes("spotube"), "Spotube"],
    [(s) => s.includes("symfonium"), "Symfonium"],
    [(s) => s.includes("plexamp"), "Plexamp"],
    [(s) => s.includes("musicolet"), "Musicolet"],
    [(s) => s.includes("poweramp"), "Poweramp"],
    [(s) => s.includes("bandcamp"), "Bandcamp"],
    [(s) => s.includes("audiomack"), "Audiomack"],
    [(s) => s.includes("yandex.music"), "Yandex Music"]
];

function classifyMusicSource(sourcePackage, sourceApp, rawIsMusicPlayer) {
    const pkg = typeof sourcePackage === "string" ? sourcePackage.trim().toLowerCase() : "";
    const app = typeof sourceApp === "string" ? sourceApp.trim() : "";

    if (pkg && (NON_MUSIC_PACKAGES.has(pkg) || pkg.endsWith(".android.youtube"))) {
        return { isMusicPlayer: false, sourceApp: app };
    }

    if (pkg) {
        for (const [matcher, label] of MUSIC_PACKAGE_PATTERNS) {
            if (matcher(pkg)) {
                const isGenericApp = !app || app.toLowerCase() === "music" || app.toLowerCase() === "audio";
                return {
                    isMusicPlayer: true,
                    sourceApp: isGenericApp ? label : app
                };
            }
        }
    }

    return {
        isMusicPlayer: rawIsMusicPlayer === undefined ? true : Boolean(rawIsMusicPlayer),
        sourceApp: app
    };
}

function readJsonBody(req) {
    return new Promise((resolve) => {
        const chunks = [];
        let size = 0;
        req.on("data", (chunk) => {
            size += chunk.length;
            if (size <= 64 * 1024) chunks.push(chunk);
        });
        req.on("end", () => {
            if (!chunks.length) return resolve({});
            try {
                resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
            } catch {
                resolve({});
            }
        });
        req.on("error", () => resolve({}));
    });
}

class LocalDiscordApiServer {
    constructor(options = {}) {
        this.host = options.host || "127.0.0.1";
        this.port = options.port !== undefined ? Number(options.port) : 26538;
        this.onCommand = typeof options.onCommand === "function" ? options.onCommand : () => {};

        this.peerConnected = false;
        this.song = null;
        this.volume = 100;
        this.isMuted = false;
        this.likeState = null; // "LIKE" | "DISLIKE" | "INDIFFERENT" | null
        this.shuffle = false;
        this.repeat = "NONE";  // "NONE" | "ALL" | "ONE"
        this.queue = [];
        this.coverBuffer = null;
        this.coverMime = "image/jpeg";
        this.coverHash = "";

        this.sockets = new Set();
        this.server = null;
        this.wss = null;
    }

    _buildPublicSong() {
        if (!this.peerConnected || !this.song || !this.song.title) return null;
        const base = `http://${this.host}:${this.port}`;
        let elapsed = Number(this.song.elapsedSeconds) || 0;
        if (!this.song.isPaused && this.song.updatedAt) {
            elapsed += (Date.now() - this.song.updatedAt) / 1000;
        }
        const duration = Number(this.song.songDuration) || 0;
        if (duration > 0) {
            elapsed = Math.min(Math.max(0, elapsed), duration);
        }

        return {
            title: this.song.title,
            artist: this.song.artist || "",
            album: this.song.album || "",
            songDuration: duration,
            elapsedSeconds: Math.floor(elapsed),
            isPaused: Boolean(this.song.isPaused),
            videoId: this.song.videoId || "",
            url: this.song.url || "",
            sourcePackage: this.song.sourcePackage || "",
            sourceApp: this.song.sourceApp || "",
            isMusicPlayer: this.song.isMusicPlayer !== false,
            imageSrc: this.coverBuffer
                ? `${base}/api/v1/cover?v=${this.coverHash}`
                : (this.song.imageSrc || null)
        };
    }

    _broadcast(payload) {
        const text = JSON.stringify(payload);
        for (const ws of this.sockets) {
            if (ws.readyState === 1) {
                try { ws.send(text); } catch { /* ignore */ }
            }
        }
    }

    setPeerConnected(connected) {
        this.peerConnected = Boolean(connected);
        if (!this.peerConnected) {
            this.song = null;
            this.queue = [];
            this.coverBuffer = null;
            this.coverHash = "";
            this._broadcast({
                type: "PLAYER_INFO",
                song: null,
                isPlaying: false,
                muted: this.isMuted,
                position: 0,
                volume: this.volume
            });
        }
    }

    updateMediaState(state) {
        if (!state || typeof state !== "object") return;
        this.peerConnected = true;

        const prevKey = this.song ? `${this.song.title}|${this.song.artist}` : "";

        if (typeof state.coverBase64 === "string" && state.coverBase64.length > 0) {
            try {
                const cleaned = state.coverBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, "");
                const buf = Buffer.from(cleaned, "base64");
                if (buf.length > 0 && buf.length <= 512 * 1024) {
                    this.coverBuffer = buf;
                    this.coverMime = state.coverMime || "image/jpeg";
                    this.coverHash = crypto.createHash("sha1").update(buf).digest("hex").slice(0, 12);
                }
            } catch {
                // Ignore invalid base64 cover
            }
        } else if (state.clearCover) {
            this.coverBuffer = null;
            this.coverHash = "";
        }

        if (state.volume !== undefined && Number.isFinite(Number(state.volume))) {
            this.volume = Math.max(0, Math.min(100, Math.round(Number(state.volume))));
        }
        if (typeof state.isMuted === "boolean") {
            this.isMuted = state.isMuted;
        }
        if (state.likeState === "LIKE" || state.likeState === "DISLIKE" || state.likeState === "INDIFFERENT" || state.likeState === null) {
            this.likeState = state.likeState;
        }
        if (typeof state.shuffle === "boolean") {
            const changed = state.shuffle !== this.shuffle;
            this.shuffle = state.shuffle;
            if (changed) {
                this._broadcast({ type: "SHUFFLE_CHANGED", shuffle: this.shuffle });
            }
        }
        if (state.repeat === "NONE" || state.repeat === "ALL" || state.repeat === "ONE") {
            const changed = state.repeat !== this.repeat;
            this.repeat = state.repeat;
            if (changed) {
                this._broadcast({ type: "REPEAT_CHANGED", repeat: this.repeat });
            }
        }
        if (Array.isArray(state.queue)) {
            this.queue = state.queue
                .slice(0, 25)
                .filter((item) => item && typeof item.title === "string" && item.title.trim())
                .map((item) => ({
                    id: item.id !== undefined ? Number(item.id) : 0,
                    title: String(item.title).trim().slice(0, 128),
                    artist: String(item.artist || "").trim().slice(0, 128)
                }));
            this._broadcast({ type: "QUEUE_CHANGED", queue: this.queue });
        }

        if (state.song === null) {
            this.song = null;
            this._broadcast({
                type: "PLAYER_INFO",
                song: null,
                isPlaying: false,
                muted: this.isMuted,
                position: 0,
                volume: this.volume
            });
            return;
        }

        if (state.song && typeof state.song === "object" && state.song.title) {
            const rawSourcePkg = String(state.song.sourcePackage || "");
            const classified = classifyMusicSource(
                rawSourcePkg,
                String(state.song.sourceApp || ""),
                state.song.isMusicPlayer
            );
            this.song = {
                title: String(state.song.title),
                artist: String(state.song.artist || ""),
                album: String(state.song.album || ""),
                songDuration: Number(state.song.songDuration) || 0,
                elapsedSeconds: Number(state.song.elapsedSeconds) || 0,
                isPaused: Boolean(state.song.isPaused),
                videoId: String(state.song.videoId || ""),
                url: String(state.song.url || ""),
                sourcePackage: rawSourcePkg,
                sourceApp: classified.sourceApp,
                isMusicPlayer: classified.isMusicPlayer,
                imageSrc: state.song.imageSrc || null,
                updatedAt: Date.now()
            };

            const publicSong = this._buildPublicSong();
            const nextKey = `${this.song.title}|${this.song.artist}`;
            if (nextKey !== prevKey) {
                this._broadcast({
                    type: "VIDEO_CHANGED",
                    song: publicSong,
                    position: publicSong.elapsedSeconds
                });
            }
            this._broadcast({
                type: "PLAYER_STATE_CHANGED",
                isPlaying: !publicSong.isPaused,
                position: publicSong.elapsedSeconds
            });
            this._broadcast({
                type: "VOLUME_CHANGED",
                volume: this.volume,
                muted: this.isMuted
            });
        }
    }

    start() {
        if (this.server) return Promise.resolve({ host: this.host, port: this.port });

        this.server = http.createServer(async (req, res) => {
            res.setHeader("Access-Control-Allow-Origin", "*");
            res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
            res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");

            if (req.method === "OPTIONS") {
                res.writeHead(204);
                res.end();
                return;
            }

            const url = new URL(req.url, `http://${this.host}`);

            if (req.method === "GET" && (url.pathname === "/api/v1/song" || url.pathname === "/api/v1/song-info")) {
                const publicSong = this._buildPublicSong();
                if (!publicSong) {
                    res.writeHead(204);
                    res.end();
                    return;
                }
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify(publicSong));
                return;
            }

            if (req.method === "GET" && url.pathname === "/api/v1/cover") {
                if (!this.coverBuffer) {
                    res.writeHead(404);
                    res.end();
                    return;
                }
                res.writeHead(200, {
                    "Content-Type": this.coverMime,
                    "Cache-Control": "no-store"
                });
                res.end(this.coverBuffer);
                return;
            }

            if (req.method === "GET" && url.pathname === "/api/v1/volume") {
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ state: this.volume, isMuted: this.isMuted }));
                return;
            }

            if (req.method === "POST" && url.pathname === "/api/v1/toggle-play") {
                this.onCommand({ action: "toggle-play" });
                res.writeHead(204);
                res.end();
                return;
            }

            if (req.method === "POST" && url.pathname === "/api/v1/next") {
                this.onCommand({ action: "next" });
                res.writeHead(204);
                res.end();
                return;
            }

            if (req.method === "POST" && url.pathname === "/api/v1/previous") {
                this.onCommand({ action: "previous" });
                res.writeHead(204);
                res.end();
                return;
            }

            if (req.method === "POST" && (url.pathname === "/api/v1/seek-to" || url.pathname === "/api/v1/seek")) {
                const body = await readJsonBody(req);
                const seconds = Number(body.seconds);
                if (Number.isFinite(seconds) && seconds >= 0) {
                    this.onCommand({ action: "seek-to", seconds: Math.round(seconds) });
                }
                res.writeHead(204);
                res.end();
                return;
            }

            if (req.method === "POST" && url.pathname === "/api/v1/volume") {
                const body = await readJsonBody(req);
                const volume = Number(body.volume);
                if (Number.isFinite(volume)) {
                    const clamped = Math.max(0, Math.min(100, Math.round(volume)));
                    this.volume = clamped;
                    this.isMuted = clamped === 0;
                    this.onCommand({ action: "volume", volume: clamped });
                }
                res.writeHead(204);
                res.end();
                return;
            }

            if (req.method === "POST" && url.pathname === "/api/v1/toggle-mute") {
                this.isMuted = !this.isMuted;
                this.onCommand({ action: "toggle-mute" });
                res.writeHead(204);
                res.end();
                return;
            }

            if (req.method === "GET" && url.pathname === "/api/v1/like-state") {
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ state: this.likeState }));
                return;
            }

            if (req.method === "POST" && url.pathname === "/api/v1/like") {
                this.likeState = this.likeState === "LIKE" ? "INDIFFERENT" : "LIKE";
                this.onCommand({ action: "like" });
                res.writeHead(204);
                res.end();
                return;
            }

            if (req.method === "GET" && url.pathname === "/api/v1/shuffle") {
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ state: this.shuffle }));
                return;
            }

            if (req.method === "POST" && url.pathname === "/api/v1/shuffle") {
                this.shuffle = !this.shuffle;
                this.onCommand({ action: "shuffle" });
                this._broadcast({ type: "SHUFFLE_CHANGED", shuffle: this.shuffle });
                res.writeHead(204);
                res.end();
                return;
            }

            if (req.method === "GET" && url.pathname === "/api/v1/repeat-mode") {
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ mode: this.repeat }));
                return;
            }

            if (req.method === "POST" && url.pathname === "/api/v1/switch-repeat") {
                const order = ["NONE", "ALL", "ONE"];
                const nextIdx = (order.indexOf(this.repeat) + 1) % order.length;
                this.repeat = order[nextIdx];
                this.onCommand({ action: "switch-repeat" });
                this._broadcast({ type: "REPEAT_CHANGED", repeat: this.repeat });
                res.writeHead(204);
                res.end();
                return;
            }

            if (req.method === "GET" && url.pathname === "/api/v1/queue") {
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ items: this.queue }));
                return;
            }

            if (req.method === "POST" && url.pathname === "/api/v1/play-queue-item") {
                const body = await readJsonBody(req);
                const id = Number(body.id);
                if (Number.isFinite(id)) {
                    this.onCommand({ action: "play-queue-item", id });
                }
                res.writeHead(204);
                res.end();
                return;
            }

            if (req.method === "POST" && url.pathname === "/api/v1/play-search") {
                const body = await readJsonBody(req);
                const query = typeof body.query === "string" ? body.query.trim().slice(0, 128) : "";
                if (query) {
                    this.onCommand({ action: "play-search", query });
                }
                res.writeHead(204);
                res.end();
                return;
            }

            res.writeHead(404, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Not found" }));
        });

        this.wss = new WebSocketServer({ noServer: true });
        this.server.on("upgrade", (req, socket, head) => {
            const url = new URL(req.url, `http://${this.host}`);
            if (url.pathname !== "/api/v1/ws") {
                socket.destroy();
                return;
            }
            this.wss.handleUpgrade(req, socket, head, (ws) => {
                this.sockets.add(ws);
                ws.on("close", () => this.sockets.delete(ws));
                const publicSong = this._buildPublicSong();
                ws.send(JSON.stringify({
                    type: "PLAYER_INFO",
                    song: publicSong,
                    isPlaying: publicSong ? !publicSong.isPaused : false,
                    muted: this.isMuted,
                    position: publicSong ? publicSong.elapsedSeconds : 0,
                    volume: this.volume,
                    repeat: this.repeat,
                    shuffle: this.shuffle,
                    queue: this.queue
                }));
            });
        });

        return new Promise((resolve, reject) => {
            this.server.once("error", reject);
            this.server.listen(this.port, this.host, () => {
                const addr = this.server.address();
                this.port = addr.port;
                resolve({ host: addr.address, port: addr.port });
            });
        });
    }

    stop() {
        for (const ws of this.sockets) {
            try { ws.close(1001); } catch { /* ignore */ }
        }
        this.sockets.clear();
        if (!this.server) return Promise.resolve();
        const srv = this.server;
        const wss = this.wss;
        this.server = null;
        this.wss = null;
        return new Promise((resolve) => {
            if (wss) wss.close(() => srv.close(resolve));
            else srv.close(resolve);
        });
    }
}

module.exports = { LocalDiscordApiServer, classifyMusicSource };
