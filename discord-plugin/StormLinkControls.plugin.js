/**
 * @name StormLinkControls
 * @description Mini-lecteur multi-plateformes (YouTube Music, Spotify, Deezer, Metrolist...) piloté par StormLink PC : s'active uniquement pour les lecteurs de musique, avec file d'attente/playlists, accent dynamique, paroles synchronisées et statut Discord local.
 * @version 2.1.1
 * @author MMRStorm
 * @source https://github.com/MMRStorm/StormLink
 */

"use strict";

const PLUGIN_NAME = "StormLinkControls";
const STYLE_ID = "StormLinkControls-style";
const PORTAL_HOST_ID = "stormlink-controls-portal-host";
const AUTH_CLIENT_ID = "betterdiscord-stormlink-controls";
const DEFAULT_SERVER_URL = "http://127.0.0.1:26538";
const DEFAULT_POLL_INTERVAL = 1000;
const MIN_POLL_INTERVAL = 250;
const MAX_POLL_INTERVAL = 10000;
const WS_HEARTBEAT_INTERVAL = 10000;
const POLL_TIMEOUT_MS = 2500;
const ACTION_TIMEOUT_MS = 4000;
const VOLUME_LOCK_MS = 1200;
const SEEK_KEYBOARD_STEP = 5;
const VOLUME_WHEEL_STEP = 5;
const VOLUME_THROTTLE_MS = 80;
const FALLBACK_CHECK_DELAY_MS = 500;
const PORTAL_GUARD_INTERVAL_MS = 2000;

const DEFAULT_SETTINGS = Object.freeze({
    serverUrl: DEFAULT_SERVER_URL,
    authToken: "",
    pollInterval: DEFAULT_POLL_INTERVAL,
    hideWhenPaused: false,
    showWhenIdle: true,
    musicPlayersOnly: true,
    favoritePlaylists: "Titres likés, Mix découvertes, Chill",
    useWebSocket: true,
    coverClickAction: "copy",
    enableDiscordStatus: true,
    dynamicAccentColor: true,
    showExtraControls: true
});

const STYLES = `
.ytm-controls-root {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 8px 10px 9px;
    background-color: var(--background-secondary-alt, var(--bg-surface-overlay, var(--background-floating)));
    border-bottom: 1px solid var(--background-modifier-accent);
    color: var(--text-normal, var(--header-primary));
    box-sizing: border-box;
    font-family: var(--font-primary);
    user-select: none;
    z-index: 2;
}

.ytm-controls-root *,
.ytm-controls-root *::before,
.ytm-controls-root *::after {
    box-sizing: border-box;
}

.ytm-controls-header {
    display: flex;
    align-items: center;
    gap: 9px;
    min-width: 0;
}

.ytm-cover-button {
    position: relative;
    flex: 0 0 40px;
    width: 40px;
    height: 40px;
    padding: 0;
    margin: 0;
    border: none;
    border-radius: 6px;
    overflow: hidden;
    background-color: var(--background-modifier-active, var(--background-modifier-accent));
    color: var(--interactive-normal, var(--text-muted));
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: transform 0.14s ease, box-shadow 0.14s ease;
}

.ytm-cover-button:hover {
    transform: translateY(-1px);
    box-shadow: var(--elevation-high, var(--elevation-medium));
}

.ytm-cover-button:focus-visible {
    outline: 2px solid var(--focus-primary, var(--brand-experiment));
    outline-offset: 2px;
}

.ytm-cover-img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
}

.ytm-cover-overlay {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    background-color: var(--background-floating, var(--background-secondary-alt));
    color: var(--interactive-active, var(--text-normal));
    opacity: 0;
    transition: opacity 0.14s ease;
    pointer-events: none;
}

.ytm-cover-button:hover .ytm-cover-overlay,
.ytm-cover-button:focus-visible .ytm-cover-overlay {
    opacity: 0.88;
}

.ytm-meta {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
}

.ytm-title-wrap {
    width: 100%;
    overflow: hidden;
    white-space: nowrap;
}

.ytm-title-text {
    display: inline-block;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 13px;
    font-weight: 600;
    line-height: 16px;
    color: var(--text-normal, var(--header-primary));
    vertical-align: top;
}

.ytm-title-wrap.is-overflowing:hover .ytm-title-text,
.ytm-controls-header:hover .ytm-title-wrap.is-overflowing .ytm-title-text {
    max-width: none;
    overflow: visible;
    text-overflow: clip;
    will-change: transform;
    animation: ytm-marquee var(--ytm-duration, 6s) linear infinite alternate;
}

@keyframes ytm-marquee {
    0%, 15% {
        transform: translateX(0);
    }
    85%, 100% {
        transform: translateX(calc(var(--ytm-overflow, 0px) * -1));
    }
}

.ytm-artist {
    font-size: 11.5px;
    font-weight: 500;
    line-height: 14px;
    color: var(--text-muted, var(--header-secondary));
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.ytm-progress-row {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
}

.ytm-time {
    flex: 0 0 auto;
    font-size: 10px;
    font-weight: 500;
    line-height: 12px;
    color: var(--text-muted, var(--header-secondary));
    font-variant-numeric: tabular-nums;
    min-width: 26px;
}

.ytm-time.is-end {
    text-align: right;
}

.ytm-progress-hit {
    position: relative;
    flex: 1 1 auto;
    height: 14px;
    display: flex;
    align-items: center;
    cursor: pointer;
    touch-action: none;
    border-radius: 999px;
}

.ytm-progress-hit:focus-visible {
    outline: 2px solid var(--focus-primary, var(--brand-experiment));
    outline-offset: 1px;
}

.ytm-progress-track {
    position: relative;
    width: 100%;
    height: 4px;
    border-radius: 999px;
    background-color: var(--background-modifier-active, var(--background-modifier-accent));
    overflow: visible;
    transition: height 0.12s ease;
}

.ytm-progress-hit:hover .ytm-progress-track,
.ytm-progress-hit.is-dragging .ytm-progress-track {
    height: 5px;
}

.ytm-progress-fill {
    position: relative;
    height: 100%;
    border-radius: 999px;
    background-color: var(--ytm-accent, var(--brand-experiment));
    min-width: 0;
}

.ytm-progress-thumb {
    position: absolute;
    right: -5px;
    top: 50%;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background-color: var(--interactive-active, var(--text-normal));
    transform: translateY(-50%) scale(0);
    transition: transform 0.12s ease;
    pointer-events: none;
}

.ytm-progress-hit:hover .ytm-progress-thumb,
.ytm-progress-hit.is-dragging .ytm-progress-thumb,
.ytm-progress-hit:focus-visible .ytm-progress-thumb {
    transform: translateY(-50%) scale(1);
}

.ytm-controls-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
}

.ytm-playback-group {
    display: flex;
    align-items: center;
    gap: 4px;
    margin: 0 auto;
    padding-left: 24px;
}

.ytm-icon-btn {
    width: 28px;
    height: 28px;
    padding: 0;
    margin: 0;
    border: none;
    border-radius: 6px;
    background-color: transparent;
    color: var(--interactive-normal, var(--text-muted));
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: background-color 0.12s ease, color 0.12s ease, transform 0.08s ease;
}

.ytm-icon-btn:hover {
    background-color: var(--background-modifier-hover);
    color: var(--interactive-hover, var(--text-normal));
}

.ytm-icon-btn:active {
    background-color: var(--background-modifier-active, var(--background-modifier-hover));
    color: var(--interactive-active, var(--text-normal));
    transform: scale(0.94);
}

.ytm-icon-btn:focus-visible {
    outline: 2px solid var(--focus-primary, var(--brand-experiment));
    outline-offset: 1px;
}

.ytm-icon-btn.is-primary {
    width: 30px;
    height: 30px;
    border-radius: 50%;
    background-color: var(--background-modifier-hover);
    color: var(--interactive-active, var(--text-normal));
}

.ytm-icon-btn.is-primary:hover {
    background-color: var(--ytm-accent, var(--brand-experiment));
    color: var(--white-500, var(--interactive-active, var(--text-normal)));
}

.ytm-icon-btn.is-active {
    color: var(--ytm-accent, var(--brand-experiment));
}

.ytm-icon-btn.is-small {
    width: 24px;
    height: 24px;
}

.ytm-extra-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 2px;
    padding-top: 2px;
    border-top: 1px solid var(--background-modifier-accent);
}

.ytm-lyrics-box {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 5px 7px;
    border-radius: 6px;
    background-color: var(--background-modifier-hover);
    font-size: 11px;
    line-height: 14px;
}

.ytm-lyric-current {
    color: var(--ytm-accent, var(--text-normal));
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.ytm-lyric-next {
    color: var(--text-muted, var(--header-secondary));
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.ytm-icon-btn.is-muted {
    color: var(--status-danger, var(--text-danger, var(--interactive-normal)));
}

.ytm-volume-wrap {
    position: relative;
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    justify-content: center;
}

.ytm-volume-popover {
    position: absolute;
    bottom: calc(100% + 6px);
    right: -4px;
    width: 34px;
    padding: 8px 0 6px;
    border-radius: 8px;
    background-color: var(--background-floating, var(--background-secondary-alt));
    border: 1px solid var(--background-modifier-accent);
    box-shadow: var(--elevation-high);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    opacity: 0;
    visibility: hidden;
    transform: translateY(4px);
    transition: opacity 0.14s ease, transform 0.14s ease, visibility 0.14s ease;
    z-index: 20;
}

.ytm-volume-wrap:hover .ytm-volume-popover,
.ytm-volume-wrap:focus-within .ytm-volume-popover,
.ytm-volume-wrap.is-open .ytm-volume-popover {
    opacity: 1;
    visibility: visible;
    transform: translateY(0);
}

.ytm-volume-slider-box {
    width: 24px;
    height: 76px;
    display: flex;
    align-items: center;
    justify-content: center;
}

.ytm-volume-slider {
    -webkit-appearance: none;
    appearance: none;
    width: 72px;
    height: 4px;
    border-radius: 999px;
    background-color: var(--background-modifier-active, var(--background-modifier-accent));
    transform: rotate(-90deg);
    cursor: pointer;
    margin: 0;
}

.ytm-volume-slider:focus-visible {
    outline: 2px solid var(--focus-primary, var(--brand-experiment));
    outline-offset: 3px;
}

.ytm-volume-slider::-webkit-slider-thumb {
    -webkit-appearance: none;
    appearance: none;
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background-color: var(--brand-experiment);
    border: 2px solid var(--background-floating, var(--background-secondary-alt));
    cursor: pointer;
    transition: transform 0.1s ease;
}

.ytm-volume-slider::-webkit-slider-thumb:hover {
    transform: scale(1.15);
}

.ytm-volume-value {
    font-size: 10px;
    font-weight: 600;
    line-height: 12px;
    color: var(--text-muted, var(--header-secondary));
    font-variant-numeric: tabular-nums;
}

.ytm-controls-portal-host {
    width: 100%;
    flex: 0 0 auto;
}

.ytm-controls-root.is-idle {
    gap: 0;
    padding: 7px 10px;
}

.ytm-idle-row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
}

.ytm-idle-icon {
    flex: 0 0 24px;
    width: 24px;
    height: 24px;
    border-radius: 5px;
    background-color: var(--background-modifier-active, var(--background-modifier-accent));
    color: var(--brand-experiment);
    display: flex;
    align-items: center;
    justify-content: center;
}

.ytm-idle-meta {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
}

.ytm-idle-title {
    font-size: 12px;
    font-weight: 600;
    line-height: 15px;
    color: var(--text-normal, var(--header-primary));
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.ytm-idle-sub {
    font-size: 11px;
    line-height: 13px;
    color: var(--text-muted, var(--header-secondary));
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.ytm-source-badge {
    font-size: 10px;
    font-weight: 600;
    line-height: 12px;
    padding: 1px 5px;
    border-radius: 999px;
    background-color: var(--background-modifier-active, var(--background-modifier-accent));
    color: var(--ytm-accent, var(--brand-experiment));
    align-self: flex-start;
    max-width: 100%;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.ytm-queue-box {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 7px;
    border-radius: 6px;
    background-color: var(--background-tertiary, var(--background-primary));
    border: 1px solid var(--background-modifier-accent);
    max-height: 180px;
    overflow-y: auto;
}

.ytm-queue-search-row {
    display: flex;
    gap: 4px;
}

.ytm-queue-input {
    flex: 1 1 auto;
    min-width: 0;
    border: 1px solid var(--background-modifier-accent);
    border-radius: 4px;
    padding: 4px 6px;
    font-size: 11px;
    background-color: var(--background-secondary-alt, var(--background-secondary));
    color: var(--text-normal, var(--header-primary));
}

.ytm-queue-go {
    border: none;
    border-radius: 4px;
    padding: 4px 7px;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    background-color: var(--ytm-accent, var(--brand-experiment));
    color: var(--text-normal, var(--header-primary));
}

.ytm-chips-row {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
}

.ytm-chip {
    border: 1px solid var(--background-modifier-accent);
    border-radius: 999px;
    padding: 2px 7px;
    font-size: 10.5px;
    cursor: pointer;
    background-color: var(--background-modifier-hover, var(--background-secondary));
    color: var(--text-normal, var(--header-primary));
}

.ytm-chip:hover {
    border-color: var(--ytm-accent, var(--brand-experiment));
}

.ytm-queue-label {
    font-size: 10px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--text-muted, var(--header-secondary));
}

.ytm-queue-list {
    display: flex;
    flex-direction: column;
    gap: 2px;
}

.ytm-queue-item {
    display: flex;
    flex-direction: column;
    text-align: left;
    border: none;
    border-radius: 4px;
    padding: 4px 6px;
    cursor: pointer;
    background-color: transparent;
    color: var(--text-normal, var(--header-primary));
}

.ytm-queue-item:hover {
    background-color: var(--background-modifier-hover, var(--background-modifier-accent));
}

.ytm-queue-item-title {
    font-size: 11.5px;
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.ytm-queue-item-artist {
    font-size: 10.5px;
    color: var(--text-muted, var(--header-secondary));
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}
`;

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

function normalizeServerUrl(raw) {
    if (typeof raw !== "string") return DEFAULT_SERVER_URL;
    const trimmed = raw.trim().replace(/\/+$/, "");
    if (!trimmed) return DEFAULT_SERVER_URL;

    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            return DEFAULT_SERVER_URL;
        }
        return parsed.origin + parsed.pathname.replace(/\/+$/, "");
    } catch {
        return DEFAULT_SERVER_URL;
    }
}

function normalizePollInterval(raw) {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return DEFAULT_POLL_INTERVAL;
    return clamp(Math.round(parsed), MIN_POLL_INTERVAL, MAX_POLL_INTERVAL);
}

function normalizeSettings(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    return {
        serverUrl: normalizeServerUrl(source.serverUrl),
        authToken: typeof source.authToken === "string" ? source.authToken.trim() : "",
        pollInterval: normalizePollInterval(source.pollInterval),
        hideWhenPaused: Boolean(source.hideWhenPaused),
        showWhenIdle: source.showWhenIdle === undefined ? true : Boolean(source.showWhenIdle),
        musicPlayersOnly: source.musicPlayersOnly === undefined ? true : Boolean(source.musicPlayersOnly),
        favoritePlaylists: typeof source.favoritePlaylists === "string"
            ? source.favoritePlaylists
            : "Titres likés, Mix découvertes, Chill",
        useWebSocket: source.useWebSocket === undefined ? true : Boolean(source.useWebSocket),
        coverClickAction: source.coverClickAction === "open" ? "open" : "copy",
        enableDiscordStatus: source.enableDiscordStatus === undefined ? true : Boolean(source.enableDiscordStatus),
        dynamicAccentColor: source.dynamicAccentColor === undefined ? true : Boolean(source.dynamicAccentColor),
        showExtraControls: source.showExtraControls === undefined ? true : Boolean(source.showExtraControls)
    };
}

const LYRICS_CACHE = new Map();
const MAX_LYRICS_CACHE = 30;

function parseLrc(lrcText) {
    if (typeof lrcText !== "string" || !lrcText.trim()) return [];
    const lines = [];
    const re = /^\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]\s*(.*)$/;
    for (const raw of lrcText.split(/\r?\n/)) {
        const match = re.exec(raw.trim());
        if (!match) continue;
        const mins = Number(match[1]);
        const secs = Number(match[2]);
        const fracRaw = match[3] || "0";
        const frac = Number(fracRaw) / Math.pow(10, fracRaw.length);
        const text = (match[4] || "").trim();
        if (!text) continue;
        lines.push({ time: mins * 60 + secs + frac, text });
    }
    return lines.sort((a, b) => a.time - b.time);
}

async function fetchSyncedLyrics(title, artist, duration) {
    if (!title) return { lines: [], plain: null };
    const key = `${title.toLowerCase()}|${(artist || "").toLowerCase()}`;
    if (LYRICS_CACHE.has(key)) return LYRICS_CACHE.get(key);

    const fetcher = typeof BdApi !== "undefined" && BdApi.Net && typeof BdApi.Net.fetch === "function"
        ? BdApi.Net.fetch.bind(BdApi.Net)
        : (typeof window !== "undefined" && window.fetch ? window.fetch.bind(window) : null);
    if (!fetcher) return { lines: [], plain: null };

    try {
        const params = new URLSearchParams({ track_name: title });
        if (artist) params.set("artist_name", artist);
        if (duration > 0) params.set("duration", String(Math.round(duration)));
        const res = await fetcher(`https://lrclib.net/api/get?${params.toString()}`, {
            method: "GET",
            headers: { Accept: "application/json" }
        });
        if (!res.ok) return { lines: [], plain: null };
        const data = await res.json();
        const result = {
            lines: parseLrc(data && data.syncedLyrics),
            plain: data && typeof data.plainLyrics === "string" ? data.plainLyrics.split(/\r?\n/).find((l) => l.trim()) || null : null
        };
        if (LYRICS_CACHE.size >= MAX_LYRICS_CACHE) {
            const firstKey = LYRICS_CACHE.keys().next().value;
            LYRICS_CACHE.delete(firstKey);
        }
        LYRICS_CACHE.set(key, result);
        return result;
    } catch {
        return { lines: [], plain: null };
    }
}

function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    let h = 0;
    let s = 0;
    if (max !== min) {
        const d = max - min;
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        switch (max) {
            case r: h = (g - b) / d + (g < b ? 6 : 0); break;
            case g: h = (b - r) / d + 2; break;
            case b: h = (r - g) / d + 4; break;
        }
        h /= 6;
    }
    return [h, s, l];
}

function extractAccentFromImage(imageUrl) {
    return new Promise((resolve) => {
        if (!imageUrl || typeof Image !== "function" || typeof document === "undefined") {
            resolve(null);
            return;
        }
        const img = new Image();
        img.crossOrigin = "anonymous";
        img.onload = () => {
            try {
                const canvas = document.createElement("canvas");
                canvas.width = 24;
                canvas.height = 24;
                const ctx = canvas.getContext("2d");
                if (!ctx) return resolve(null);
                ctx.drawImage(img, 0, 0, 24, 24);
                const data = ctx.getImageData(0, 0, 24, 24).data;
                let rSum = 0; let gSum = 0; let bSum = 0; let count = 0;
                for (let i = 0; i < data.length; i += 4) {
                    const a = data[i + 3];
                    if (a < 180) continue;
                    const r = data[i]; const g = data[i + 1]; const b = data[i + 2];
                    const [, s, l] = rgbToHsl(r, g, b);
                    if (s > 0.25 && l > 0.22 && l < 0.82) {
                        rSum += r; gSum += g; bSum += b; count += 1;
                    }
                }
                if (count === 0) return resolve(null);
                const r = Math.min(255, Math.round(rSum / count));
                const g = Math.min(255, Math.round(gSum / count));
                const b = Math.min(255, Math.round(bSum / count));
                resolve(`rgb(${r}, ${g}, ${b})`);
            } catch {
                resolve(null);
            }
        };
        img.onerror = () => resolve(null);
        img.src = imageUrl;
    });
}

function formatTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
    const total = Math.floor(seconds);
    const hrs = Math.floor(total / 3600);
    const mins = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    const paddedSecs = String(secs).padStart(2, "0");
    if (hrs > 0) {
        return `${hrs}:${String(mins).padStart(2, "0")}:${paddedSecs}`;
    }
    return `${mins}:${paddedSecs}`;
}

function buildSongUrl(song) {
    if (!song) return null;
    if (typeof song.url === "string" && /^https?:\/\//i.test(song.url)) {
        return song.url;
    }
    if (typeof song.videoId === "string" && song.videoId.trim()) {
        return `https://music.youtube.com/watch?v=${encodeURIComponent(song.videoId.trim())}`;
    }
    return null;
}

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

function normalizeSong(data, prevSong) {
    if (!data || typeof data !== "object") return null;
    const title = typeof data.title === "string" ? data.title.trim() : "";
    if (!title) return null;

    const durationRaw = Number(data.songDuration);
    const elapsedRaw = Number(data.elapsedSeconds);
    const songDuration = Number.isFinite(durationRaw) && durationRaw > 0 ? durationRaw : 0;
    const elapsedSeconds = Number.isFinite(elapsedRaw) && elapsedRaw >= 0
        ? (songDuration > 0 ? Math.min(elapsedRaw, songDuration) : elapsedRaw)
        : (prevSong && prevSong.videoId === data.videoId ? prevSong.elapsedSeconds : 0);

    let imageSrc = null;
    if (typeof data.imageSrc === "string") {
        const trimmedImg = data.imageSrc.trim();
        if (/^https?:\/\//i.test(trimmedImg) || /^data:image\/[a-zA-Z0-9+.-]+;base64,/i.test(trimmedImg)) {
            imageSrc = trimmedImg;
        } else if (trimmedImg.startsWith("/")) {
            imageSrc = trimmedImg;
        }
    }

    const sourcePackage = typeof data.sourcePackage === "string" ? data.sourcePackage.trim() : "";
    const rawSourceApp = typeof data.sourceApp === "string" ? data.sourceApp.trim() : "";
    const classified = classifyMusicSource(sourcePackage, rawSourceApp, data.isMusicPlayer);

    return {
        title,
        artist: typeof data.artist === "string" ? data.artist.trim() : "",
        album: typeof data.album === "string" ? data.album.trim() : "",
        imageSrc,
        songDuration,
        elapsedSeconds,
        isPaused: Boolean(data.isPaused),
        url: typeof data.url === "string" ? data.url.trim() : "",
        videoId: typeof data.videoId === "string" ? data.videoId.trim() : "",
        sourcePackage,
        sourceApp: classified.sourceApp,
        isMusicPlayer: classified.isMusicPlayer,
        syncedAt: Date.now()
    };
}

function copyText(text) {
    if (!text) return Promise.resolve(false);
    try {
        if (window.DiscordNative && window.DiscordNative.clipboard && typeof window.DiscordNative.clipboard.copy === "function") {
            window.DiscordNative.clipboard.copy(text);
            return Promise.resolve(true);
        }
    } catch {
        // Fallback to standard clipboard API
    }

    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        return navigator.clipboard.writeText(text).then(() => true, () => false);
    }

    return Promise.resolve(false);
}

function openExternalUrl(url) {
    if (!url || !/^https?:\/\//i.test(url)) return;
    window.open(url, "_blank", "noopener,noreferrer");
}

function showToast(message, type) {
    if (typeof BdApi !== "undefined" && BdApi.UI && typeof BdApi.UI.showToast === "function") {
        BdApi.UI.showToast(message, { type: type || "info" });
    }
}

class PlayerStore {
    constructor(initialSettings) {
        this.state = {
            connected: false,
            authError: false,
            song: null,
            volume: 100,
            isMuted: false,
            likeState: null,
            shuffle: false,
            repeat: "NONE",
            queue: [],
            settings: { ...initialSettings }
        };
        this.listeners = new Set();
    }

    getState() {
        return this.state;
    }

    setState(partial) {
        const next = typeof partial === "function" ? partial(this.state) : partial;
        if (!next || typeof next !== "object") return;
        this.state = { ...this.state, ...next };
        for (const listener of this.listeners) {
            try {
                listener(this.state);
            } catch {
                // Keep other listeners running
            }
        }
    }

    subscribe(listener) {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    clear() {
        this.listeners.clear();
    }
}

class PearApiClient {
    constructor(store) {
        this.store = store;
        this.running = false;
        this.pollTimer = null;
        this.resyncTimer = null;
        this.wsReconnectTimer = null;
        this.ws = null;
        this.wsOpen = false;
        this.wsDisabledForSession = false;
        this.pendingControllers = new Set();
        this.songEndpoint = "/api/v1/song";
        this.seekEndpoint = "/api/v1/seek-to";
        this.volumeEndpointSupported = true;
        this.volumeLockUntil = 0;
        this.consecutiveFailures = 0;
        this.pollInFlight = false;
    }

    get settings() {
        return this.store.getState().settings;
    }

    start() {
        if (this.running) return;
        this.running = true;
        this.wsDisabledForSession = false;
        this.consecutiveFailures = 0;
        this._pollCycle();
    }

    stop() {
        this.running = false;
        this._clearTimers();
        this._closeWebSocket();
        this._abortPendingRequests();
    }

    reconfigure() {
        this.songEndpoint = "/api/v1/song";
        this.seekEndpoint = "/api/v1/seek-to";
        this.volumeEndpointSupported = true;
        this.wsDisabledForSession = false;
        this.consecutiveFailures = 0;
        this._clearTimers();
        this._closeWebSocket();
        this._abortPendingRequests();

        if (this.running) {
            this._pollCycle();
        }
    }

    _clearTimers() {
        if (this.pollTimer !== null) {
            clearTimeout(this.pollTimer);
            this.pollTimer = null;
        }
        if (this.resyncTimer !== null) {
            clearTimeout(this.resyncTimer);
            this.resyncTimer = null;
        }
        if (this.wsReconnectTimer !== null) {
            clearTimeout(this.wsReconnectTimer);
            this.wsReconnectTimer = null;
        }
    }

    _abortPendingRequests() {
        for (const controller of this.pendingControllers) {
            try {
                controller.abort();
            } catch {
                // Ignore abort errors
            }
        }
        this.pendingControllers.clear();
    }

    _buildHeaders(hasJsonBody) {
        const headers = {
            Accept: "application/json"
        };
        if (hasJsonBody) {
            headers["Content-Type"] = "application/json";
        }
        const token = this.settings.authToken;
        if (token) {
            headers.Authorization = `Bearer ${token}`;
        }
        return headers;
    }

    async _request(path, options = {}, timeoutMs = POLL_TIMEOUT_MS) {
        const url = `${this.settings.serverUrl}${path}`;
        const hasBody = options.body !== undefined;
        const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
        let timeoutId = null;

        if (controller) {
            this.pendingControllers.add(controller);
            timeoutId = setTimeout(() => {
                try {
                    controller.abort();
                } catch {
                    // Ignore abort errors
                }
            }, timeoutMs);
        }

        const init = {
            method: options.method || "GET",
            headers: options.skipAuth ? { Accept: "application/json", ...(hasBody ? { "Content-Type": "application/json" } : {}) } : this._buildHeaders(hasBody),
            ...(hasBody ? { body: JSON.stringify(options.body) } : {}),
            ...(controller ? { signal: controller.signal } : {})
        };

        const fetcher = typeof BdApi !== "undefined" && BdApi.Net && typeof BdApi.Net.fetch === "function"
            ? BdApi.Net.fetch.bind(BdApi.Net)
            : window.fetch.bind(window);

        try {
            return await fetcher(url, init);
        } finally {
            if (timeoutId !== null) clearTimeout(timeoutId);
            if (controller) this.pendingControllers.delete(controller);
        }
    }

    async _pollCycle() {
        if (!this.running) return;
        if (!this.pollInFlight) {
            this.pollInFlight = true;
            try {
                await this.pollOnce();
            } finally {
                this.pollInFlight = false;
            }
        }
        this._scheduleNextPoll();
    }

    _scheduleNextPoll(overrideDelay) {
        if (!this.running) return;
        if (this.pollTimer !== null) {
            clearTimeout(this.pollTimer);
            this.pollTimer = null;
        }

        let delay;
        if (typeof overrideDelay === "number") {
            delay = overrideDelay;
        } else if (this.wsOpen) {
            delay = WS_HEARTBEAT_INTERVAL;
        } else if (this.consecutiveFailures > 0) {
            const base = Math.max(this.settings.pollInterval, 2500);
            delay = Math.min(base + Math.min(this.consecutiveFailures - 1, 5) * 500, 5000);
        } else {
            delay = this.settings.pollInterval;
        }

        this.pollTimer = setTimeout(() => {
            this.pollTimer = null;
            this._pollCycle();
        }, delay);
    }

    _scheduleResync(delay = 220) {
        if (!this.running) return;
        if (this.resyncTimer !== null) {
            clearTimeout(this.resyncTimer);
        }
        this.resyncTimer = setTimeout(() => {
            this.resyncTimer = null;
            if (this.running && !this.pollInFlight) {
                this.pollOnce();
            }
        }, delay);
    }

    async pollOnce() {
        if (!this.running) return false;

        try {
            let response = await this._request(this.songEndpoint, { method: "GET" }, POLL_TIMEOUT_MS);

            if (response.status === 404 && this.songEndpoint === "/api/v1/song") {
                this.songEndpoint = "/api/v1/song-info";
                response = await this._request(this.songEndpoint, { method: "GET" }, POLL_TIMEOUT_MS);
            }

            if (!this.running) return false;

            if (response.status === 401 || response.status === 403) {
                this.consecutiveFailures += 1;
                this._closeWebSocket();
                this.store.setState({
                    connected: false,
                    authError: true,
                    song: null
                });
                return false;
            }

            if (response.status === 204) {
                this.consecutiveFailures = 0;
                this.store.setState({
                    connected: true,
                    authError: false,
                    song: null
                });
                this._maybeOpenWebSocket();
                return true;
            }

            if (!response.ok) {
                this.consecutiveFailures += 1;
                this._closeWebSocket();
                this.store.setState({
                    connected: false,
                    authError: false,
                    song: null
                });
                return false;
            }

            const rawSong = await response.json();
            if (!this.running) return false;

            const prevSong = this.store.getState().song;
            const song = normalizeSong(rawSong, prevSong);
            this.consecutiveFailures = 0;
            this.store.setState({
                connected: true,
                authError: false,
                song
            });

            if (this.volumeEndpointSupported && Date.now() >= this.volumeLockUntil) {
                this._fetchVolume();
            }
            if (this.settings.showExtraControls) {
                this._fetchExtraStates();
            }

            this._maybeOpenWebSocket();
            return true;
        } catch {
            if (!this.running) return false;
            this.consecutiveFailures += 1;
            this._closeWebSocket();
            const current = this.store.getState();
            if (current.connected || current.song !== null || current.authError) {
                this.store.setState({
                    connected: false,
                    authError: false,
                    song: null
                });
            }
            return false;
        }
    }

    async _fetchVolume() {
        if (!this.running || !this.volumeEndpointSupported) return;
        try {
            const response = await this._request("/api/v1/volume", { method: "GET" }, POLL_TIMEOUT_MS);
            if (!this.running) return;
            if (response.status === 404) {
                this.volumeEndpointSupported = false;
                return;
            }
            if (!response.ok) return;
            if (Date.now() < this.volumeLockUntil) return;

            const data = await response.json();
            if (!data || typeof data !== "object") return;
            const rawLevel = data.state !== undefined ? data.state : data.volume;
            const patch = {};
            if (Number.isFinite(Number(rawLevel))) {
                patch.volume = clamp(Math.round(Number(rawLevel)), 0, 100);
            }
            if (typeof data.isMuted === "boolean") {
                patch.isMuted = data.isMuted;
            }
            if (Object.keys(patch).length > 0) {
                this.store.setState(patch);
            }
        } catch {
            // Silent error handling
        }
    }

    async _fetchExtraStates() {
        if (!this.running) return;
        try {
            const [likeRes, shufRes, repRes, qRes] = await Promise.allSettled([
                this._request("/api/v1/like-state", { method: "GET" }, POLL_TIMEOUT_MS),
                this._request("/api/v1/shuffle", { method: "GET" }, POLL_TIMEOUT_MS),
                this._request("/api/v1/repeat-mode", { method: "GET" }, POLL_TIMEOUT_MS),
                this._request("/api/v1/queue", { method: "GET" }, POLL_TIMEOUT_MS)
            ]);
            if (!this.running) return;
            const patch = {};
            if (likeRes.status === "fulfilled" && likeRes.value.ok) {
                const d = await likeRes.value.json();
                if (d && "state" in d) patch.likeState = d.state;
            }
            if (shufRes.status === "fulfilled" && shufRes.value.ok) {
                const d = await shufRes.value.json();
                if (d && typeof d.state === "boolean") patch.shuffle = d.state;
            }
            if (repRes.status === "fulfilled" && repRes.value.ok) {
                const d = await repRes.value.json();
                if (d && typeof d.mode === "string") patch.repeat = d.mode;
            }
            if (qRes.status === "fulfilled" && qRes.value.ok) {
                const d = await qRes.value.json();
                if (d && Array.isArray(d.items)) patch.queue = d.items;
            }
            if (Object.keys(patch).length > 0) {
                this.store.setState(patch);
            }
        } catch {
            // Silent error handling
        }
    }

    async toggleLike() {
        const cur = this.store.getState().likeState;
        this.store.setState({ likeState: cur === "LIKE" ? "INDIFFERENT" : "LIKE" });
        try {
            await this._request("/api/v1/like", { method: "POST" }, ACTION_TIMEOUT_MS);
        } catch {
            // Silent error handling
        } finally {
            this._scheduleResync(250);
        }
    }

    async toggleShuffle() {
        const cur = this.store.getState().shuffle;
        this.store.setState({ shuffle: !cur });
        try {
            await this._request("/api/v1/shuffle", { method: "POST" }, ACTION_TIMEOUT_MS);
        } catch {
            // Silent error handling
        } finally {
            this._scheduleResync(250);
        }
    }

    async switchRepeat() {
        const order = ["NONE", "ALL", "ONE"];
        const cur = this.store.getState().repeat;
        const nextMode = order[(order.indexOf(cur) + 1) % order.length];
        this.store.setState({ repeat: nextMode });
        try {
            await this._request("/api/v1/switch-repeat", {
                method: "POST",
                body: { iteration: 1 }
            }, ACTION_TIMEOUT_MS);
        } catch {
            // Silent error handling
        } finally {
            this._scheduleResync(250);
        }
    }

    async playQueueItem(id) {
        try {
            await this._request("/api/v1/play-queue-item", {
                method: "POST",
                body: { id: Number(id) }
            }, ACTION_TIMEOUT_MS);
        } catch {
            // Silent error handling
        } finally {
            this._scheduleResync(250);
        }
    }

    async playSearch(query) {
        const cleaned = typeof query === "string" ? query.trim() : "";
        if (!cleaned) return;
        try {
            await this._request("/api/v1/play-search", {
                method: "POST",
                body: { query: cleaned }
            }, ACTION_TIMEOUT_MS);
            showToast(`Lancement : « ${cleaned} »`, "success");
        } catch {
            // Silent error handling
        } finally {
            this._scheduleResync(400);
        }
    }

    _maybeOpenWebSocket() {
        if (!this.running || !this.settings.useWebSocket || this.wsDisabledForSession) return;
        if (this.ws || this.wsOpen) return;
        if (!this.store.getState().connected) return;
        if (typeof WebSocket !== "function") {
            this.wsDisabledForSession = true;
            return;
        }

        let wsUrl;
        try {
            const base = new URL(this.settings.serverUrl);
            base.protocol = base.protocol === "https:" ? "wss:" : "ws:";
            base.pathname = `${base.pathname.replace(/\/+$/, "")}/api/v1/ws`;
            base.search = "";
            if (this.settings.authToken) {
                base.searchParams.set("token", this.settings.authToken);
            }
            wsUrl = base.toString();
        } catch {
            this.wsDisabledForSession = true;
            return;
        }

        let socket;
        try {
            socket = new WebSocket(wsUrl);
        } catch {
            this.wsDisabledForSession = true;
            return;
        }

        this.ws = socket;

        socket.onopen = () => {
            if (!this.running || this.ws !== socket) {
                this._safeCloseSocket(socket);
                return;
            }
            this.wsOpen = true;
            this._scheduleNextPoll(WS_HEARTBEAT_INTERVAL);
        };

        socket.onmessage = (event) => {
            if (!this.running || this.ws !== socket) return;
            this._handleWsMessage(event.data);
        };

        socket.onerror = () => {
            // Handled silently on close
        };

        socket.onclose = (event) => {
            if (this.ws !== socket) return;
            this.ws = null;
            this.wsOpen = false;
            if (!this.running) return;

            if (event && event.code === 1008) {
                this.store.setState({ connected: false, authError: true, song: null });
                return;
            }

            if (this.store.getState().connected) {
                this._scheduleNextPoll(this.settings.pollInterval);
                this.wsReconnectTimer = setTimeout(() => {
                    this.wsReconnectTimer = null;
                    this._maybeOpenWebSocket();
                }, 5000);
            }
        };
    }

    _handleWsMessage(raw) {
        if (typeof raw !== "string") return;
        let payload;
        try {
            payload = JSON.parse(raw);
        } catch {
            return;
        }
        if (!payload || typeof payload !== "object") return;

        const current = this.store.getState();
        const prevSong = current.song;

        switch (payload.type) {
            case "PLAYER_INFO": {
                const next = {
                    connected: true,
                    authError: false,
                    song: payload.song ? normalizeSong({
                        ...payload.song,
                        isPaused: payload.isPlaying !== undefined ? !payload.isPlaying : payload.song.isPaused,
                        elapsedSeconds: payload.position !== undefined ? payload.position : payload.song.elapsedSeconds
                    }, prevSong) : null
                };
                if (Date.now() >= this.volumeLockUntil) {
                    if (Number.isFinite(Number(payload.volume))) {
                        next.volume = clamp(Math.round(Number(payload.volume)), 0, 100);
                    }
                    if (typeof payload.muted === "boolean") {
                        next.isMuted = payload.muted;
                    }
                }
                this.store.setState(next);
                break;
            }
            case "VIDEO_CHANGED": {
                const nextSong = normalizeSong({
                    ...payload.song,
                    elapsedSeconds: payload.position !== undefined ? payload.position : 0
                }, prevSong);
                this.store.setState({ connected: true, authError: false, song: nextSong });
                break;
            }
            case "PLAYER_STATE_CHANGED": {
                if (!prevSong) break;
                const position = Number.isFinite(Number(payload.position))
                    ? Number(payload.position)
                    : prevSong.elapsedSeconds;
                this.store.setState({
                    song: {
                        ...prevSong,
                        isPaused: payload.isPlaying !== undefined ? !payload.isPlaying : prevSong.isPaused,
                        elapsedSeconds: prevSong.songDuration > 0 ? Math.min(Math.max(0, position), prevSong.songDuration) : Math.max(0, position),
                        syncedAt: Date.now()
                    }
                });
                break;
            }
            case "POSITION_CHANGED": {
                if (!prevSong || !Number.isFinite(Number(payload.position))) break;
                const pos = Number(payload.position);
                this.store.setState({
                    song: {
                        ...prevSong,
                        elapsedSeconds: prevSong.songDuration > 0 ? Math.min(Math.max(0, pos), prevSong.songDuration) : Math.max(0, pos),
                        syncedAt: Date.now()
                    }
                });
                break;
            }
            case "VOLUME_CHANGED": {
                if (Date.now() < this.volumeLockUntil) break;
                const patch = {};
                if (Number.isFinite(Number(payload.volume))) {
                    patch.volume = clamp(Math.round(Number(payload.volume)), 0, 100);
                }
                if (typeof payload.muted === "boolean") {
                    patch.isMuted = payload.muted;
                }
                if (Object.keys(patch).length > 0) {
                    this.store.setState(patch);
                }
                break;
            }
            case "SHUFFLE_CHANGED": {
                if (typeof payload.shuffle === "boolean") {
                    this.store.setState({ shuffle: payload.shuffle });
                }
                break;
            }
            case "REPEAT_CHANGED": {
                if (typeof payload.repeat === "string") {
                    this.store.setState({ repeat: payload.repeat });
                }
                break;
            }
            case "QUEUE_CHANGED": {
                if (Array.isArray(payload.queue)) {
                    this.store.setState({ queue: payload.queue });
                }
                break;
            }
            default:
                break;
        }
    }

    _safeCloseSocket(socket) {
        if (!socket) return;
        try {
            socket.onopen = null;
            socket.onmessage = null;
            socket.onerror = null;
            socket.onclose = null;
            if (socket.readyState === 0 || socket.readyState === 1) {
                socket.close(1000, "Plugin stopped");
            }
        } catch {
            // Ignore close errors
        }
    }

    _closeWebSocket() {
        if (this.wsReconnectTimer !== null) {
            clearTimeout(this.wsReconnectTimer);
            this.wsReconnectTimer = null;
        }
        if (this.ws) {
            const socket = this.ws;
            this.ws = null;
            this.wsOpen = false;
            this._safeCloseSocket(socket);
        } else {
            this.wsOpen = false;
        }
    }

    async togglePlay() {
        const song = this.store.getState().song;
        if (song) {
            const elapsed = !song.isPaused && song.syncedAt
                ? song.elapsedSeconds + (Date.now() - song.syncedAt) / 1000
                : song.elapsedSeconds;
            const clamped = song.songDuration > 0 ? Math.min(elapsed, song.songDuration) : elapsed;
            this.store.setState({
                song: {
                    ...song,
                    isPaused: !song.isPaused,
                    elapsedSeconds: Math.max(0, clamped),
                    syncedAt: Date.now()
                }
            });
        }

        try {
            await this._request("/api/v1/toggle-play", { method: "POST" }, ACTION_TIMEOUT_MS);
        } catch {
            // Silent error handling
        } finally {
            this._scheduleResync(200);
        }
    }

    async next() {
        try {
            await this._request("/api/v1/next", { method: "POST" }, ACTION_TIMEOUT_MS);
        } catch {
            // Silent error handling
        } finally {
            this._scheduleResync(250);
        }
    }

    async previous() {
        try {
            await this._request("/api/v1/previous", { method: "POST" }, ACTION_TIMEOUT_MS);
        } catch {
            // Silent error handling
        } finally {
            this._scheduleResync(250);
        }
    }

    async seekTo(seconds) {
        const song = this.store.getState().song;
        const maxDur = song && song.songDuration > 0 ? song.songDuration : Math.max(0, Number(seconds) || 0);
        const target = clamp(Math.round(Number(seconds) || 0), 0, Math.round(maxDur));

        if (song) {
            this.store.setState({
                song: {
                    ...song,
                    elapsedSeconds: target,
                    syncedAt: Date.now()
                }
            });
        }

        try {
            let response = await this._request(this.seekEndpoint, {
                method: "POST",
                body: { seconds: target }
            }, ACTION_TIMEOUT_MS);

            if (response.status === 404 && this.seekEndpoint === "/api/v1/seek-to") {
                this.seekEndpoint = "/api/v1/seek";
                await this._request(this.seekEndpoint, {
                    method: "POST",
                    body: { seconds: target }
                }, ACTION_TIMEOUT_MS);
            }
        } catch {
            // Silent error handling
        } finally {
            this._scheduleResync(250);
        }
    }

    async setVolume(volume) {
        const level = clamp(Math.round(Number(volume) || 0), 0, 100);
        this.volumeLockUntil = Date.now() + VOLUME_LOCK_MS;
        this.store.setState({
            volume: level,
            isMuted: level === 0
        });

        try {
            await this._request("/api/v1/volume", {
                method: "POST",
                body: { volume: level }
            }, ACTION_TIMEOUT_MS);
        } catch {
            // Silent error handling
        }
    }

    async toggleMute() {
        const current = this.store.getState();
        this.volumeLockUntil = Date.now() + VOLUME_LOCK_MS;
        this.store.setState({ isMuted: !current.isMuted });

        try {
            await this._request("/api/v1/toggle-mute", { method: "POST" }, ACTION_TIMEOUT_MS);
        } catch {
            // Silent error handling
        }
    }

    async requestAuthToken() {
        try {
            const response = await this._request(`/auth/${encodeURIComponent(AUTH_CLIENT_ID)}`, {
                method: "POST",
                skipAuth: true
            }, 15000);

            if (response.status === 403) {
                return { ok: false, error: "Autorisation refusée par le serveur local." };
            }
            if (!response.ok) {
                return { ok: false, error: `Réponse HTTP ${response.status} du serveur local.` };
            }

            const data = await response.json();
            if (data && typeof data.accessToken === "string" && data.accessToken.trim()) {
                return { ok: true, token: data.accessToken.trim() };
            }
            return { ok: false, error: "Aucun token retourné par le serveur." };
        } catch {
            return { ok: false, error: "Impossible de joindre StormLink PC." };
        }
    }

    async testConnection() {
        try {
            let response = await this._request(this.songEndpoint, { method: "GET" }, ACTION_TIMEOUT_MS);
            if (response.status === 404 && this.songEndpoint === "/api/v1/song") {
                this.songEndpoint = "/api/v1/song-info";
                response = await this._request(this.songEndpoint, { method: "GET" }, ACTION_TIMEOUT_MS);
            }

            if (response.status === 401 || response.status === 403) {
                return { ok: false, message: "Authentification requise (token manquant ou invalide)." };
            }
            if (response.status === 204) {
                return { ok: true, message: "Connecté à StormLink PC (aucune musique en lecture)." };
            }
            if (!response.ok) {
                return { ok: false, message: `Erreur HTTP ${response.status}.` };
            }

            const data = await response.json();
            const title = data && typeof data.title === "string" ? data.title.trim() : "";
            return {
                ok: true,
                message: title
                    ? `Connecté à StormLink PC — « ${title} »`
                    : "Connecté à StormLink PC."
            };
        } catch {
            return { ok: false, message: `StormLink PC injoignable sur ${this.settings.serverUrl}.` };
        }
    }
}

function createIcons(React) {
    const h = React.createElement;
    const baseProps = {
        width: 16,
        height: 16,
        viewBox: "0 0 24 24",
        fill: "currentColor",
        "aria-hidden": true
    };

    return {
        musicNote: () => h("svg", { ...baseProps, width: 18, height: 18 },
            h("path", { d: "M12 3v10.55a4 4 0 1 0 2 3.45V7h4V3h-6z" })
        ),
        previous: () => h("svg", baseProps,
            h("path", { d: "M6 6h2v12H6zm3.5 6 8.5 6V6z" })
        ),
        next: () => h("svg", baseProps,
            h("path", { d: "M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z" })
        ),
        play: () => h("svg", baseProps,
            h("path", { d: "M8 5v14l11-7z" })
        ),
        pause: () => h("svg", baseProps,
            h("path", { d: "M6 5h4v14H6zm8 0h4v14h-4z" })
        ),
        copy: () => h("svg", { ...baseProps, width: 14, height: 14 },
            h("path", { d: "M16 1H4a2 2 0 0 0-2 2v14h2V3h12V1zm3 4H8a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2zm0 16H8V7h11v14z" })
        ),
        external: () => h("svg", { ...baseProps, width: 14, height: 14 },
            h("path", { d: "M14 3v2h3.59l-9.83 9.83 1.41 1.41L19 6.41V10h2V3h-7zm5 16H5V5h7V3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7h-2v7z" })
        ),
        volumeHigh: () => h("svg", baseProps,
            h("path", { d: "M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0 0 14 7.97v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z" })
        ),
        volumeLow: () => h("svg", baseProps,
            h("path", { d: "M7 9v6h4l5 5V4l-5 5H7zm11.5 3A4.5 4.5 0 0 0 16 7.97v8.05c1.48-.73 2.5-2.25 2.5-4.02z" })
        ),
        volumeMuted: () => h("svg", baseProps,
            h("path", { d: "M16.5 12A4.5 4.5 0 0 0 14 7.97v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51A8.8 8.8 0 0 0 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3 3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06a8.99 8.99 0 0 0 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4 9.91 6.09 12 8.18V4z" })
        ),
        heart: (filled) => h("svg", { ...baseProps, width: 14, height: 14 },
            filled
                ? h("path", { d: "M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" })
                : h("path", { d: "M16.5 3c-1.74 0-3.41.81-4.5 2.09C10.91 3.81 9.24 3 7.5 3 4.42 3 2 5.42 2 8.5c0 3.78 3.4 6.86 8.55 11.54L12 21.35l1.45-1.32C18.6 15.36 22 12.28 22 8.5 22 5.42 19.58 3 16.5 3zm-4.4 15.55-.1.1-.1-.1C7.14 14.24 4 11.39 4 8.5 4 6.5 5.5 5 7.5 5c1.54 0 3.04.99 3.57 2.36h1.87C13.46 5.99 14.96 5 16.5 5c2 0 3.5 1.5 3.5 3.5 0 2.89-3.14 5.74-7.9 10.05z" })
        ),
        shuffle: () => h("svg", { ...baseProps, width: 14, height: 14 },
            h("path", { d: "M10.59 9.17 5.41 4 4 5.41l5.17 5.17 1.42-1.41zM14.5 4l2.04 2.04L4 18.59 5.41 20 17.96 7.46 20 9.5V4h-5.5zm.33 9.41-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04-3.13-3.13z" })
        ),
        repeat: (one) => h("svg", { ...baseProps, width: 14, height: 14 },
            one
                ? h("path", { d: "M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4zm-4-2V9h-1l-2 1v1h1.5v4H13z" })
                : h("path", { d: "M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z" })
        ),
        lyrics: () => h("svg", { ...baseProps, width: 14, height: 14 },
            h("path", { d: "M4 6h16v2H4zm0 5h12v2H4zm0 5h16v2H4z" })
        ),
        queue: () => h("svg", { ...baseProps, width: 14, height: 14 },
            h("path", { d: "M15 6H3v2h12V6zm0 4H3v2h12v-2zM3 16h8v-2H3v2zM17 6v8.18c-.31-.11-.65-.18-1-.18-1.66 0-3 1.34-3 3s1.34 3 3 3 3-1.34 3-3V8h3V6h-5z" })
        )
    };
}

function createComponents(React) {
    const h = React.createElement;
    const Icons = createIcons(React);

    class YtmErrorBoundary extends React.Component {
        constructor(props) {
            super(props);
            this.state = { hasError: false };
        }

        static getDerivedStateFromError() {
            return { hasError: true };
        }

        componentDidCatch() {
            // Prevent crashing Discord's account panel
        }

        render() {
            if (this.state.hasError) return null;
            return this.props.children;
        }
    }

    function YouTubeMusicPlayer({ store, client, onMount }) {
        const [snapshot, setSnapshot] = React.useState(() => store.getState());
        const [imgFailed, setImgFailed] = React.useState(false);
        const [dragRatio, setDragRatio] = React.useState(null);
        const [tick, setTick] = React.useState(0);
        const [overflowPx, setOverflowPx] = React.useState(0);
        const [volumeOpen, setVolumeOpen] = React.useState(false);
        const [accentColor, setAccentColor] = React.useState(null);
        const [showLyrics, setShowLyrics] = React.useState(false);
        const [showQueue, setShowQueue] = React.useState(false);
        const [searchQuery, setSearchQuery] = React.useState("");
        const [lyricsData, setLyricsData] = React.useState({ lines: [], plain: null });

        const titleWrapRef = React.useRef(null);
        const titleTextRef = React.useRef(null);
        const progressRef = React.useRef(null);
        const dragRatioRef = React.useRef(null);
        const dragCleanupRef = React.useRef(null);
        const volumeThrottleRef = React.useRef(null);
        const pendingVolumeRef = React.useRef(null);

        const { connected, song, volume, isMuted, likeState, shuffle, repeat, queue, settings } = snapshot;
        const songUrl = buildSongUrl(song);
        const resolvedCover = song && song.imageSrc
            ? (song.imageSrc.startsWith("/") ? `${settings.serverUrl}${song.imageSrc}` : song.imageSrc)
            : null;

        React.useEffect(() => {
            if (typeof onMount === "function") onMount(true);
            const unsubscribe = store.subscribe(setSnapshot);
            return () => {
                unsubscribe();
                if (typeof onMount === "function") onMount(false);
                if (dragCleanupRef.current) {
                    dragCleanupRef.current();
                    dragCleanupRef.current = null;
                }
                if (volumeThrottleRef.current !== null) {
                    clearTimeout(volumeThrottleRef.current);
                    volumeThrottleRef.current = null;
                }
            };
        }, [store, onMount]);

        React.useEffect(() => {
            setImgFailed(false);
        }, [resolvedCover]);

        React.useEffect(() => {
            let cancelled = false;
            if (!settings.dynamicAccentColor || !resolvedCover) {
                setAccentColor(null);
                return () => { cancelled = true; };
            }
            extractAccentFromImage(resolvedCover).then((col) => {
                if (!cancelled) setAccentColor(col);
            });
            return () => { cancelled = true; };
        }, [resolvedCover, settings.dynamicAccentColor]);

        React.useEffect(() => {
            let cancelled = false;
            if (!showLyrics || !song || !song.title) {
                return () => { cancelled = true; };
            }
            setLyricsData({ lines: [], plain: null });
            fetchSyncedLyrics(song.title, song.artist, song.songDuration).then((res) => {
                if (!cancelled) setLyricsData(res);
            });
            return () => { cancelled = true; };
        }, [showLyrics, song && song.title, song && song.artist]);

        React.useEffect(() => {
            if (!song || song.isPaused || dragRatio !== null) return undefined;
            const id = setInterval(() => setTick((t) => t + 1), 250);
            return () => clearInterval(id);
        }, [song && song.isPaused, song && song.videoId, dragRatio !== null]);

        React.useEffect(() => {
            const wrap = titleWrapRef.current;
            const text = titleTextRef.current;
            if (!wrap || !text) {
                setOverflowPx(0);
                return;
            }
            const delta = Math.ceil(text.scrollWidth - wrap.clientWidth);
            setOverflowPx(delta > 2 ? delta : 0);
        }, [song && song.title, connected, settings.hideWhenPaused]);

        const hasSong = Boolean(song && song.title);
        const blockedByMusicFilter = Boolean(hasSong && settings.musicPlayersOnly && song.isMusicPlayer === false);
        const isIdleVisible = Boolean(connected && (!hasSong || blockedByMusicFilter) && settings.showWhenIdle);
        const isVisible = Boolean(
            connected &&
            hasSong &&
            !blockedByMusicFilter &&
            !(settings.hideWhenPaused && song.isPaused)
        );

        const duration = song && song.songDuration > 0 ? song.songDuration : 0;
        let displayElapsed = 0;
        if (song) {
            void tick;
            if (dragRatio !== null && duration > 0) {
                displayElapsed = dragRatio * duration;
            } else {
                const liveDelta = !song.isPaused && song.syncedAt
                    ? (Date.now() - song.syncedAt) / 1000
                    : 0;
                displayElapsed = song.elapsedSeconds + liveDelta;
                if (duration > 0) displayElapsed = clamp(displayElapsed, 0, duration);
            }
        }

        const progressPercent = duration > 0 ? clamp((displayElapsed / duration) * 100, 0, 100) : 0;

        const computeRatioFromClientX = (clientX) => {
            const el = progressRef.current;
            if (!el) return 0;
            const rect = el.getBoundingClientRect();
            if (!rect.width) return 0;
            return clamp((clientX - rect.left) / rect.width, 0, 1);
        };

        const handleProgressPointerDown = (event) => {
            if (event.button !== 0 || duration <= 0) return;
            event.preventDefault();
            const initialRatio = computeRatioFromClientX(event.clientX);
            dragRatioRef.current = initialRatio;
            setDragRatio(initialRatio);

            const handleMove = (moveEvent) => {
                const ratio = computeRatioFromClientX(moveEvent.clientX);
                dragRatioRef.current = ratio;
                setDragRatio(ratio);
            };

            const removeDragListeners = () => {
                window.removeEventListener("pointermove", handleMove);
                window.removeEventListener("pointerup", handleUp);
                window.removeEventListener("pointercancel", handleUp);
                dragCleanupRef.current = null;
            };

            const handleUp = (upEvent) => {
                removeDragListeners();
                const finalRatio = upEvent && typeof upEvent.clientX === "number"
                    ? computeRatioFromClientX(upEvent.clientX)
                    : (dragRatioRef.current !== null ? dragRatioRef.current : initialRatio);
                dragRatioRef.current = null;
                setDragRatio(null);
                client.seekTo(finalRatio * duration);
            };

            if (dragCleanupRef.current) dragCleanupRef.current();
            dragCleanupRef.current = removeDragListeners;
            window.addEventListener("pointermove", handleMove);
            window.addEventListener("pointerup", handleUp);
            window.addEventListener("pointercancel", handleUp);
        };

        const handleProgressKeyDown = (event) => {
            if (duration <= 0) return;
            if (event.key === "ArrowRight") {
                event.preventDefault();
                client.seekTo(Math.min(duration, displayElapsed + SEEK_KEYBOARD_STEP));
            } else if (event.key === "ArrowLeft") {
                event.preventDefault();
                client.seekTo(Math.max(0, displayElapsed - SEEK_KEYBOARD_STEP));
            } else if (event.key === "Home") {
                event.preventDefault();
                client.seekTo(0);
            } else if (event.key === "End") {
                event.preventDefault();
                client.seekTo(duration);
            }
        };

        const flushVolume = () => {
            if (volumeThrottleRef.current !== null) {
                clearTimeout(volumeThrottleRef.current);
                volumeThrottleRef.current = null;
            }
            if (pendingVolumeRef.current !== null) {
                const next = pendingVolumeRef.current;
                pendingVolumeRef.current = null;
                client.setVolume(next);
            }
        };

        const handleVolumeInput = (event) => {
            const next = clamp(Math.round(Number(event.target.value) || 0), 0, 100);
            pendingVolumeRef.current = next;
            store.setState({ volume: next, isMuted: next === 0 });
            if (volumeThrottleRef.current === null) {
                volumeThrottleRef.current = setTimeout(flushVolume, VOLUME_THROTTLE_MS);
            }
        };

        const handleVolumeWheel = (event) => {
            event.preventDefault();
            const delta = event.deltaY < 0 ? VOLUME_WHEEL_STEP : -VOLUME_WHEEL_STEP;
            const base = isMuted ? 0 : volume;
            client.setVolume(clamp(base + delta, 0, 100));
        };

        const executeCoverAction = (mode) => {
            if (!songUrl) {
                showToast("Lien du morceau indisponible.", "warning");
                return;
            }
            if (mode === "open") {
                openExternalUrl(songUrl);
            } else {
                copyText(songUrl).then((copied) => {
                    showToast(
                        copied ? "Lien YouTube Music copié !" : "Impossible de copier le lien.",
                        copied ? "success" : "error"
                    );
                });
            }
        };

        const handleCoverClick = (event) => {
            const primary = settings.coverClickAction;
            const secondary = primary === "open" ? "copy" : "open";
            const mode = event.ctrlKey || event.metaKey ? secondary : primary;
            executeCoverAction(mode);
        };

        const handleCoverContextMenu = (event) => {
            event.preventDefault();
            const secondary = settings.coverClickAction === "open" ? "copy" : "open";
            executeCoverAction(secondary);
        };

        if (!isVisible && isIdleVisible) {
            return h("div", {
                className: "ytm-controls-root is-idle",
                role: "region",
                "aria-label": "StormLink en attente"
            },
            h("div", { className: "ytm-idle-row" },
                h("div", { className: "ytm-idle-icon" }, Icons.musicNote()),
                h("div", { className: "ytm-idle-meta" },
                    h("span", { className: "ytm-idle-title" }, "StormLink"),
                    h("span", { className: "ytm-idle-sub" }, blockedByMusicFilter ? "Audio non musical en cours" : "En attente de musique")
                ),
                h("button", {
                    type: "button",
                    className: "ytm-icon-btn is-small",
                    title: "Lecture",
                    "aria-label": "Lancer la lecture",
                    onClick: () => client.togglePlay()
                }, Icons.play())
            )
            );
        }

        if (!isVisible) return null;

        const artistLabel = song.artist || "Artiste inconnu";
        const metaTooltip = song.album ? `${artistLabel} — ${song.album}` : artistLabel;
        const coverTooltip = settings.coverClickAction === "open"
            ? "Cliquer pour ouvrir sur YouTube Music (clic droit / Ctrl+clic : copier le lien)"
            : "Cliquer pour copier le lien (clic droit / Ctrl+clic : ouvrir sur YouTube Music)";

        const displayedVolume = isMuted ? 0 : volume;
        const volumeIcon = isMuted || volume === 0
            ? Icons.volumeMuted()
            : volume < 50
                ? Icons.volumeLow()
                : Icons.volumeHigh();

        const marqueeStyle = overflowPx > 0
            ? {
                "--ytm-overflow": `${overflowPx + 8}px`,
                "--ytm-duration": `${clamp(overflowPx / 24 + 2.5, 3.5, 12).toFixed(2)}s`
            }
            : undefined;

        const rootStyle = accentColor ? { "--ytm-accent": accentColor } : undefined;

        let activeLyricLine = null;
        let nextLyricLine = null;
        if (showLyrics && lyricsData.lines && lyricsData.lines.length > 0) {
            let idx = -1;
            for (let i = 0; i < lyricsData.lines.length; i++) {
                if (lyricsData.lines[i].time <= displayElapsed + 0.2) idx = i;
                else break;
            }
            if (idx >= 0) {
                activeLyricLine = lyricsData.lines[idx].text;
                nextLyricLine = lyricsData.lines[idx + 1] ? lyricsData.lines[idx + 1].text : null;
            } else {
                activeLyricLine = lyricsData.lines[0].text;
            }
        } else if (showLyrics && lyricsData.plain) {
            activeLyricLine = lyricsData.plain;
        }

        return h("div", {
            className: "ytm-controls-root",
            style: rootStyle,
            role: "region",
            "aria-label": "Contrôles YouTube Music"
        },
        h("div", { className: "ytm-controls-header" },
            h("button", {
                type: "button",
                className: "ytm-cover-button",
                title: coverTooltip,
                "aria-label": coverTooltip,
                onClick: handleCoverClick,
                onContextMenu: handleCoverContextMenu
            },
            song.imageSrc && !imgFailed
                ? h("img", {
                    className: "ytm-cover-img",
                    src: song.imageSrc.startsWith("/") ? `${settings.serverUrl}${song.imageSrc}` : song.imageSrc,
                    alt: song.title,
                    draggable: false,
                    onError: () => setImgFailed(true)
                })
                : Icons.musicNote(),
            h("span", { className: "ytm-cover-overlay" },
                settings.coverClickAction === "open" ? Icons.external() : Icons.copy()
            )
            ),
            h("div", { className: "ytm-meta" },
                h("div", {
                    ref: titleWrapRef,
                    className: `ytm-title-wrap${overflowPx > 0 ? " is-overflowing" : ""}`,
                    style: marqueeStyle,
                    title: song.title
                },
                h("span", {
                    ref: titleTextRef,
                    className: "ytm-title-text"
                }, song.title)
                ),
                h("div", {
                    className: "ytm-artist",
                    title: metaTooltip
                }, artistLabel),
                song.sourceApp
                    ? h("span", { className: "ytm-source-badge", title: `Lecteur : ${song.sourceApp}` }, song.sourceApp)
                    : null
            )
        ),
        h("div", { className: "ytm-progress-row" },
            h("span", { className: "ytm-time" }, formatTime(displayElapsed)),
            h("div", {
                ref: progressRef,
                className: `ytm-progress-hit${dragRatio !== null ? " is-dragging" : ""}`,
                role: "slider",
                tabIndex: duration > 0 ? 0 : -1,
                "aria-label": "Position de lecture",
                "aria-valuemin": 0,
                "aria-valuemax": Math.round(duration),
                "aria-valuenow": Math.round(displayElapsed),
                "aria-valuetext": `${formatTime(displayElapsed)} sur ${formatTime(duration)}`,
                onPointerDown: handleProgressPointerDown,
                onKeyDown: handleProgressKeyDown
            },
            h("div", { className: "ytm-progress-track" },
                h("div", {
                    className: "ytm-progress-fill",
                    style: { width: `${progressPercent}%` }
                },
                h("div", { className: "ytm-progress-thumb" })
                )
            )
            ),
            h("span", { className: "ytm-time is-end" }, formatTime(duration))
        ),
        h("div", { className: "ytm-controls-bar" },
            h("div", { className: "ytm-playback-group" },
                h("button", {
                    type: "button",
                    className: "ytm-icon-btn",
                    title: "Précédent",
                    "aria-label": "Morceau précédent",
                    onClick: () => client.previous()
                }, Icons.previous()),
                h("button", {
                    type: "button",
                    className: "ytm-icon-btn is-primary",
                    title: song.isPaused ? "Lecture" : "Pause",
                    "aria-label": song.isPaused ? "Reprendre la lecture" : "Mettre en pause",
                    onClick: () => client.togglePlay()
                }, song.isPaused ? Icons.play() : Icons.pause()),
                h("button", {
                    type: "button",
                    className: "ytm-icon-btn",
                    title: "Suivant",
                    "aria-label": "Morceau suivant",
                    onClick: () => client.next()
                }, Icons.next())
            ),
            h("div", {
                className: `ytm-volume-wrap${volumeOpen ? " is-open" : ""}`,
                onWheel: handleVolumeWheel,
                onMouseEnter: () => setVolumeOpen(true),
                onMouseLeave: () => setVolumeOpen(false)
            },
            h("button", {
                type: "button",
                className: `ytm-icon-btn${isMuted || volume === 0 ? " is-muted" : ""}`,
                title: isMuted ? "Réactiver le son" : `Volume : ${displayedVolume}% (clic : muet)`,
                "aria-label": isMuted ? "Réactiver le son" : "Couper le son",
                onClick: () => client.toggleMute()
            }, volumeIcon),
            h("div", { className: "ytm-volume-popover" },
                h("span", { className: "ytm-volume-value" }, `${displayedVolume}%`),
                h("div", { className: "ytm-volume-slider-box" },
                    h("input", {
                        type: "range",
                        className: "ytm-volume-slider",
                        min: 0,
                        max: 100,
                        step: 1,
                        value: displayedVolume,
                        "aria-label": "Volume",
                        onChange: handleVolumeInput,
                        onMouseUp: flushVolume,
                        onTouchEnd: flushVolume,
                        onKeyUp: flushVolume
                    })
                )
            )
            )
        ),
        settings.showExtraControls
            ? h("div", { className: "ytm-extra-bar" },
                h("button", {
                    type: "button",
                    className: `ytm-icon-btn is-small${shuffle ? " is-active" : ""}`,
                    title: shuffle ? "Aléatoire : activé" : "Activer la lecture aléatoire",
                    "aria-label": "Lecture aléatoire",
                    onClick: () => client.toggleShuffle()
                }, Icons.shuffle()),
                h("button", {
                    type: "button",
                    className: `ytm-icon-btn is-small${likeState === "LIKE" ? " is-active" : ""}`,
                    title: likeState === "LIKE" ? "Retirer le J'aime" : "J'aime",
                    "aria-label": "J'aime",
                    onClick: () => client.toggleLike()
                }, Icons.heart(likeState === "LIKE")),
                h("button", {
                    type: "button",
                    className: `ytm-icon-btn is-small${repeat !== "NONE" ? " is-active" : ""}`,
                    title: `Répétition : ${repeat}`,
                    "aria-label": "Changer le mode de répétition",
                    onClick: () => client.switchRepeat()
                }, Icons.repeat(repeat === "ONE")),
                h("button", {
                    type: "button",
                    className: `ytm-icon-btn is-small${showLyrics ? " is-active" : ""}`,
                    title: showLyrics ? "Masquer les paroles" : "Paroles synchronisées (LRCLIB)",
                    "aria-label": "Paroles synchronisées",
                    onClick: () => { setShowQueue(false); setShowLyrics((v) => !v); }
                }, Icons.lyrics()),
                h("button", {
                    type: "button",
                    className: `ytm-icon-btn is-small${showQueue ? " is-active" : ""}`,
                    title: showQueue ? "Masquer playlists / file d'attente" : "Playlists & File d'attente",
                    "aria-label": "Playlists et file d'attente",
                    onClick: () => { setShowLyrics(false); setShowQueue((v) => !v); }
                }, Icons.queue())
            )
            : null,
        showLyrics
            ? h("div", { className: "ytm-lyrics-box" },
                h("div", { className: "ytm-lyric-current" }, activeLyricLine || "Paroles indisponibles pour ce titre"),
                nextLyricLine ? h("div", { className: "ytm-lyric-next" }, nextLyricLine) : null
            )
            : null,
        showQueue
            ? h("div", { className: "ytm-queue-box" },
                h("div", { className: "ytm-queue-label" }, "Lancer une playlist / recherche"),
                h("div", { className: "ytm-queue-search-row" },
                    h("input", {
                        type: "text",
                        className: "ytm-queue-input",
                        placeholder: "Playlist, artiste ou titre…",
                        value: searchQuery,
                        onChange: (e) => setSearchQuery(e.target.value),
                        onKeyDown: (e) => {
                            if (e.key === "Enter" && searchQuery.trim()) {
                                client.playSearch(searchQuery);
                                setSearchQuery("");
                            }
                        }
                    }),
                    h("button", {
                        type: "button",
                        className: "ytm-queue-go",
                        onClick: () => {
                            if (searchQuery.trim()) {
                                client.playSearch(searchQuery);
                                setSearchQuery("");
                            }
                        }
                    }, "OK")
                ),
                h("div", { className: "ytm-chips-row" },
                    String(settings.favoritePlaylists || "")
                        .split(",")
                        .map((s) => s.trim())
                        .filter(Boolean)
                        .slice(0, 6)
                        .map((label) => h("button", {
                            key: label,
                            type: "button",
                            className: "ytm-chip",
                            onClick: () => client.playSearch(label)
                        }, label))
                ),
                Array.isArray(queue) && queue.length > 0
                    ? h("div", { className: "ytm-queue-list" },
                        h("div", { className: "ytm-queue-label" }, "À suivre"),
                        queue.slice(0, 12).map((item, idx) => h("button", {
                            key: `${item.id}-${idx}`,
                            type: "button",
                            className: "ytm-queue-item",
                            onClick: () => client.playQueueItem(item.id)
                        },
                        h("span", { className: "ytm-queue-item-title" }, item.title),
                        item.artist ? h("span", { className: "ytm-queue-item-artist" }, item.artist) : null
                        ))
                    )
                    : h("div", { className: "ytm-lyric-next" }, "File d'attente non exposée par ce lecteur")
            )
            : null
        );
    }

    return { YtmErrorBoundary, YouTubeMusicPlayer };
}

function canPatchProperty(obj, key) {
    if (!obj || !key) return false;
    try {
        const desc = Object.getOwnPropertyDescriptor(obj, key);
        if (!desc) return true;
        return Boolean(desc.writable || desc.set);
    } catch {
        return false;
    }
}

function getReactCreateRoot() {
    try {
        if (BdApi.ReactDOM && typeof BdApi.ReactDOM.createRoot === "function") {
            return BdApi.ReactDOM.createRoot.bind(BdApi.ReactDOM);
        }
        if (BdApi.Webpack && typeof BdApi.Webpack.getByKeys === "function") {
            const rdc = BdApi.Webpack.getByKeys("createRoot");
            if (rdc && typeof rdc.createRoot === "function") {
                return rdc.createRoot.bind(rdc);
            }
        }
    } catch {
        // Ignore lookup error
    }
    return null;
}

function getPanelsClassName() {
    try {
        const mod = BdApi.Webpack && typeof BdApi.Webpack.getByKeys === "function"
            ? BdApi.Webpack.getByKeys("container", "base", "panels")
            : null;
        return mod && typeof mod.panels === "string" ? mod.panels : null;
    } catch {
        return null;
    }
}

function findModuleWithKeyByStrings(strings) {
    if (!BdApi.Webpack) return null;
    const filter = BdApi.Webpack.Filters && typeof BdApi.Webpack.Filters.byStrings === "function"
        ? BdApi.Webpack.Filters.byStrings(...strings)
        : (m) => {
            if (typeof m !== "function") return false;
            const src = Function.prototype.toString.call(m);
            return strings.every((s) => src.includes(s));
        };

    try {
        if (typeof BdApi.Webpack.getModule === "function") {
            const pair = BdApi.Webpack.getModule(filter, { withKey: true, searchExports: true });
            if (Array.isArray(pair) && pair[0] && pair[1]) return pair;
        }
    } catch {
        // Older BetterDiscord versions fall back to getWithKey
    }

    try {
        if (typeof BdApi.Webpack.getWithKey === "function") {
            const pair = BdApi.Webpack.getWithKey(filter, { searchExports: true });
            if (Array.isArray(pair) && pair[0] && pair[1]) return pair;
        }
    } catch {
        // Ignore lookup error
    }

    return null;
}

function findFiberFromNode(node) {
    if (!node) return null;
    try {
        if (BdApi.ReactUtils && typeof BdApi.ReactUtils.getInternalInstance === "function") {
            return BdApi.ReactUtils.getInternalInstance(node);
        }
    } catch {
        // Fallback to fiber key scan
    }
    const key = Object.keys(node).find((k) => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$"));
    return key ? node[key] : null;
}

function forceUpdateElement(element) {
    let fiber = findFiberFromNode(element);
    let depth = 0;
    while (fiber && depth < 12) {
        if (fiber.stateNode && typeof fiber.stateNode.forceUpdate === "function") {
            try {
                fiber.stateNode.forceUpdate();
                return;
            } catch {
                // Keep walking up
            }
        }
        fiber = fiber.return;
        depth += 1;
    }
}

const RPC_SOCKET_ID = "StormLinkControls-LocalPresence";

class DiscordPresenceSync {
    constructor(store) {
        this.store = store;
        this.unsubscribe = null;
        this.lastSignature = "";
        this.dispatcher = null;
    }

    _getDispatcher() {
        if (this.dispatcher) return this.dispatcher;
        try {
            if (BdApi.Webpack && typeof BdApi.Webpack.getByKeys === "function") {
                this.dispatcher = BdApi.Webpack.getByKeys("dispatch", "subscribe", "register") || null;
            }
        } catch {
            this.dispatcher = null;
        }
        return this.dispatcher;
    }

    start() {
        if (this.unsubscribe) return;
        this.unsubscribe = this.store.subscribe((state) => this.sync(state));
        this.sync(this.store.getState());
    }

    stop() {
        if (this.unsubscribe) {
            this.unsubscribe();
            this.unsubscribe = null;
        }
        this.clear();
    }

    clear() {
        if (this.lastSignature === "CLEAR") return;
        this.lastSignature = "CLEAR";
        const d = this._getDispatcher();
        if (!d || typeof d.dispatch !== "function") return;
        try {
            d.dispatch({
                type: "LOCAL_ACTIVITY_UPDATE",
                activity: null,
                socketId: RPC_SOCKET_ID
            });
        } catch {
            // Silent fallback
        }
    }

    sync(state) {
        if (!state || !state.settings || !state.settings.enableDiscordStatus || !state.connected || !state.song || !state.song.title || state.song.isPaused || (state.settings.musicPlayersOnly && state.song.isMusicPlayer === false)) {
            this.clear();
            return;
        }

        const song = state.song;
        const now = Date.now();
        const elapsedMs = Math.max(0, Math.round((song.elapsedSeconds || 0) * 1000));
        const durationMs = Math.max(0, Math.round((song.songDuration || 0) * 1000));
        const startTs = now - elapsedMs;
        const endTs = durationMs > 0 ? startTs + durationMs : undefined;
        const appLabel = song.sourceApp || "YouTube Music";

        const signature = `${appLabel}|${song.title}|${song.artist}|${song.album}|${Math.floor(startTs / 5000)}|${durationMs}`;
        if (signature === this.lastSignature) return;
        this.lastSignature = signature;

        const d = this._getDispatcher();
        if (!d || typeof d.dispatch !== "function") return;

        const activity = {
            name: appLabel,
            type: 2,
            details: song.title.slice(0, 128),
            state: (song.artist || appLabel).slice(0, 128),
            timestamps: endTs ? { start: startTs, end: endTs } : { start: startTs }
        };

        try {
            d.dispatch({
                type: "LOCAL_ACTIVITY_UPDATE",
                activity,
                socketId: RPC_SOCKET_ID
            });
        } catch {
            // Silent fallback
        }
    }
}

module.exports = class StormLinkControls {
    constructor() {
        this.settings = normalizeSettings(DEFAULT_SETTINGS);
        this.store = null;
        this.client = null;
        this.presence = null;
        this.components = null;
        this.patchMounted = false;
        this.patched = false;
        this.fallbackTimer = null;
        this.portalRoot = null;
        this.portalHost = null;
        this.portalObserver = null;
        this.portalGuardInterval = null;
        this.panelsClass = null;
        this.handleMountChange = (mounted) => {
            this.patchMounted = mounted;
            if (mounted && this.portalHost) {
                this._unmountPortal();
            }
        };
    }

    loadSettings() {
        const saved = BdApi.Data && typeof BdApi.Data.load === "function"
            ? BdApi.Data.load(PLUGIN_NAME, "settings")
            : null;
        this.settings = normalizeSettings({ ...DEFAULT_SETTINGS, ...(saved || {}) });
    }

    saveSettings() {
        if (BdApi.Data && typeof BdApi.Data.save === "function") {
            BdApi.Data.save(PLUGIN_NAME, "settings", this.settings);
        }
    }

    updateSetting(key, value) {
        const next = normalizeSettings({ ...this.settings, [key]: value });
        const reconnectNeeded = (
            next.serverUrl !== this.settings.serverUrl ||
            next.authToken !== this.settings.authToken ||
            next.pollInterval !== this.settings.pollInterval ||
            next.useWebSocket !== this.settings.useWebSocket
        );

        this.settings = next;
        this.saveSettings();

        if (this.store) {
            this.store.setState({ settings: { ...this.settings } });
        }
        if (reconnectNeeded && this.client) {
            this.client.reconfigure();
        }
    }

    start() {
        this.loadSettings();
        this.panelsClass = getPanelsClassName();
        this.store = new PlayerStore(this.settings);
        this.client = new PearApiClient(this.store);
        this.presence = new DiscordPresenceSync(this.store);
        this.components = createComponents(BdApi.React);
        this.patchMounted = false;
        this.patched = false;

        try {
            BdApi.DOM.addStyle(STYLE_ID, STYLES);
        } catch {
            // Ignore style injection error
        }

        try {
            this._applyPatches();
        } catch {
            this.patched = false;
        }

        try {
            this._forceRefreshPanels();
        } catch {
            // Ignore force update error
        }

        try {
            this.presence.start();
        } catch {
            // Keep player running even if Discord presence fails
        }

        this.client.start();

        if (!this.patched) {
            this._mountPortal();
        } else {
            this.fallbackTimer = setTimeout(() => {
                this.fallbackTimer = null;
                if (!this.patchMounted) {
                    this._mountPortal();
                }
            }, FALLBACK_CHECK_DELAY_MS);
        }
    }

    stop() {
        if (this.fallbackTimer !== null) {
            clearTimeout(this.fallbackTimer);
            this.fallbackTimer = null;
        }

        if (this.presence) {
            this.presence.stop();
            this.presence = null;
        }

        if (this.client) {
            this.client.stop();
            this.client = null;
        }

        this._unmountPortal();

        if (BdApi.Patcher && typeof BdApi.Patcher.unpatchAll === "function") {
            BdApi.Patcher.unpatchAll(PLUGIN_NAME);
        }
        if (BdApi.DOM && typeof BdApi.DOM.removeStyle === "function") {
            BdApi.DOM.removeStyle(STYLE_ID);
        }

        this._forceRefreshPanels();

        if (this.store) {
            this.store.clear();
            this.store = null;
        }

        this.components = null;
        this.patched = false;
        this.patchMounted = false;
    }

    _wrapWithPlayer(originalResult) {
        if (!originalResult || !this.components || !this.store || !this.client) {
            return originalResult;
        }
        const React = BdApi.React;
        const { YtmErrorBoundary, YouTubeMusicPlayer } = this.components;
        const player = React.createElement(
            YtmErrorBoundary,
            { key: "ytm-controls-eb" },
            React.createElement(YouTubeMusicPlayer, {
                store: this.store,
                client: this.client,
                onMount: this.handleMountChange
            })
        );
        return React.createElement(React.Fragment, null, player, originalResult);
    }

    _patchReactExport(mod, key) {
        if (!mod || !key) return false;
        let target;
        try {
            target = mod[key];
        } catch {
            return false;
        }
        if (!target) return false;

        const memoSymbol = Symbol.for("react.memo");
        const forwardRefSymbol = Symbol.for("react.forward_ref");
        const wrap = (_, __, res) => this._wrapWithPlayer(res);

        try {
            if (typeof target === "function") {
                if (target.prototype && typeof target.prototype.render === "function" && canPatchProperty(target.prototype, "render")) {
                    BdApi.Patcher.after(PLUGIN_NAME, target.prototype, "render", wrap);
                    return true;
                }
                if (canPatchProperty(mod, key)) {
                    BdApi.Patcher.after(PLUGIN_NAME, mod, key, wrap);
                    return true;
                }
                return false;
            }

            if (typeof target === "object") {
                if (target.$$typeof === memoSymbol && target.type) {
                    if (target.type.prototype && typeof target.type.prototype.render === "function" && canPatchProperty(target.type.prototype, "render")) {
                        BdApi.Patcher.after(PLUGIN_NAME, target.type.prototype, "render", wrap);
                        return true;
                    }
                    if (typeof target.type === "function" && canPatchProperty(target, "type")) {
                        BdApi.Patcher.after(PLUGIN_NAME, target, "type", wrap);
                        return true;
                    }
                }
                if (target.$$typeof === forwardRefSymbol && typeof target.render === "function" && canPatchProperty(target, "render")) {
                    BdApi.Patcher.after(PLUGIN_NAME, target, "render", wrap);
                    return true;
                }
            }
        } catch {
            return false;
        }

        return false;
    }

    _applyPatches() {
        const accountPair = findModuleWithKeyByStrings([
            "handleOpenSettingsContextMenu",
            "shouldShowSpeakingWhileMutedTooltip",
            "renderNameZone"
        ]);
        if (accountPair && this._patchReactExport(accountPair[0], accountPair[1])) {
            this.patched = true;
            return;
        }

        const sidebarPair = findModuleWithKeyByStrings([
            "ACCOUNT_PANEL",
            "RTC_CONNECTION_PANEL",
            "ACCOUNT_A11Y_LABEL"
        ]);
        if (!sidebarPair) return;

        const [mod, key] = sidebarPair;
        const panelsClass = this.panelsClass;
        const findInTree = BdApi.Utils && typeof BdApi.Utils.findInTree === "function"
            ? BdApi.Utils.findInTree.bind(BdApi.Utils)
            : null;
        if (!findInTree) return;

        const patchCallback = (_, __, res) => {
            if (!res || !this.components || !this.store || !this.client) return res;
            const panelsNode = findInTree(res, (node) => {
                if (!node || typeof node !== "object" || !node.props) return false;
                if (node.type !== "section" && node.type !== "div") return false;
                const cls = typeof node.props.className === "string" ? node.props.className : "";
                return panelsClass ? cls.includes(panelsClass) : cls.includes("panels_");
            }, { walkable: ["props", "children"] });

            if (!panelsNode || !panelsNode.props) return res;
            const children = panelsNode.props.children;
            if (!Array.isArray(children)) return res;

            const alreadyPresent = children.some((child) => child && child.key === "ytm-controls-eb");
            if (alreadyPresent) return res;

            const React = BdApi.React;
            const { YtmErrorBoundary, YouTubeMusicPlayer } = this.components;
            const player = React.createElement(
                YtmErrorBoundary,
                { key: "ytm-controls-eb" },
                React.createElement(YouTubeMusicPlayer, {
                    store: this.store,
                    client: this.client,
                    onMount: this.handleMountChange
                })
            );
            const insertIndex = Math.max(0, children.length - 1);
            children.splice(insertIndex, 0, player);
            return res;
        };

        try {
            const target = mod[key];
            if (typeof target === "function") {
                if (target.prototype && typeof target.prototype.render === "function" && canPatchProperty(target.prototype, "render")) {
                    BdApi.Patcher.after(PLUGIN_NAME, target.prototype, "render", patchCallback);
                    this.patched = true;
                } else if (canPatchProperty(mod, key)) {
                    BdApi.Patcher.after(PLUGIN_NAME, mod, key, patchCallback);
                    this.patched = true;
                }
            }
        } catch {
            this.patched = false;
        }
    }

    _findPanelsElement() {
        if (typeof document === "undefined" || typeof document.querySelector !== "function") {
            return null;
        }
        if (this.panelsClass) {
            const firstClass = this.panelsClass.split(/\s+/)[0];
            if (firstClass) {
                const el = document.querySelector(`section.${firstClass}, div.${firstClass}, .${firstClass}`);
                if (el) return el;
            }
        }
        const byClass = document.querySelector('section[class*="panels_"], div[class*="panels_"], [class*="panels_"]');
        if (byClass) return byClass;

        const userArea = document.querySelector('[aria-label*="User area" i], [aria-label*="Zone utilisateur" i]');
        if (userArea) {
            if (typeof userArea.closest === "function") {
                const parentPanels = userArea.closest('section, [class*="panels"]');
                if (parentPanels) return parentPanels;
            }
            return userArea;
        }
        return null;
    }

    _forceRefreshPanels() {
        const el = this._findPanelsElement();
        if (el) forceUpdateElement(el);
    }

    _getMountDiagnostic() {
        if (this.patchMounted) return "Patch actif";
        if (this.portalHost && this.portalHost.isConnected) return "Portail actif";
        return this._findPanelsElement() ? "Panneau trouvé (non monté)" : "Panneau Discord introuvable";
    }

    _mountPortal() {
        if (this.patchMounted || !this.components || !this.store || !this.client) return;

        const ensureAttached = () => {
            if (this.patchMounted) {
                this._unmountPortal();
                return;
            }
            const panels = this._findPanelsElement();
            if (!panels) return;

            if (this.portalHost && this.portalHost.parentNode === panels && this.portalHost.isConnected) {
                return;
            }

            if (!this.portalHost) {
                const existing = typeof panels.querySelector === "function"
                    ? panels.querySelector(`#${PORTAL_HOST_ID}`)
                    : null;
                if (existing) {
                    this.portalHost = existing;
                } else {
                    this.portalHost = document.createElement("div");
                    this.portalHost.id = PORTAL_HOST_ID;
                    this.portalHost.className = "ytm-controls-portal-host";
                }
            }

            const accountChild = panels.lastElementChild;
            if (accountChild && accountChild !== this.portalHost) {
                panels.insertBefore(this.portalHost, accountChild);
            } else if (this.portalHost.parentNode !== panels) {
                panels.appendChild(this.portalHost);
            }

            if (!this.portalRoot) {
                const React = BdApi.React;
                const { YtmErrorBoundary, YouTubeMusicPlayer } = this.components;
                const element = React.createElement(
                    YtmErrorBoundary,
                    null,
                    React.createElement(YouTubeMusicPlayer, {
                        store: this.store,
                        client: this.client
                    })
                );

                const createRoot = getReactCreateRoot();
                if (createRoot) {
                    this.portalRoot = createRoot(this.portalHost);
                    this.portalRoot.render(element);
                } else if (BdApi.ReactDOM && typeof BdApi.ReactDOM.render === "function") {
                    BdApi.ReactDOM.render(element, this.portalHost);
                    this.portalRoot = { legacy: true };
                }
            }
        };

        ensureAttached();

        if (!this.portalObserver && typeof MutationObserver === "function" && document.body) {
            this.portalObserver = new MutationObserver(() => {
                if (!this.portalHost || !this.portalHost.isConnected) {
                    ensureAttached();
                }
            });
            try {
                this.portalObserver.observe(document.body, { childList: true, subtree: true });
            } catch {
                this.portalObserver = null;
            }
        }

        if (this.portalGuardInterval === null) {
            this.portalGuardInterval = setInterval(() => {
                if (!this.patchMounted && (!this.portalHost || !this.portalHost.isConnected)) {
                    ensureAttached();
                }
            }, PORTAL_GUARD_INTERVAL_MS);
        }
    }

    _unmountPortal() {
        if (this.portalGuardInterval !== null) {
            clearInterval(this.portalGuardInterval);
            this.portalGuardInterval = null;
        }
        if (this.portalObserver) {
            this.portalObserver.disconnect();
            this.portalObserver = null;
        }
        if (this.portalRoot) {
            try {
                if (this.portalRoot.legacy && BdApi.ReactDOM && typeof BdApi.ReactDOM.unmountComponentAtNode === "function" && this.portalHost) {
                    BdApi.ReactDOM.unmountComponentAtNode(this.portalHost);
                } else if (typeof this.portalRoot.unmount === "function") {
                    this.portalRoot.unmount();
                }
            } catch {
                // Ignore unmount errors
            }
            this.portalRoot = null;
        }
        if (this.portalHost) {
            if (this.portalHost.parentNode) {
                this.portalHost.parentNode.removeChild(this.portalHost);
            }
            this.portalHost = null;
        }
    }

    getSettingsPanel() {
        this.loadSettings();

        const handleRequestToken = async () => {
            const tempClient = this.client || new PearApiClient(new PlayerStore(this.settings));
            const result = await tempClient.requestAuthToken();
            if (result.ok && result.token) {
                this.updateSetting("authToken", result.token);
                showToast("Token récupéré et enregistré !", "success");
            } else {
                showToast(result.error || "Échec de récupération du token.", "error");
            }
        };

        const handleTestConnection = async () => {
            const tempClient = this.client || new PearApiClient(new PlayerStore(this.settings));
            const result = await tempClient.testConnection();
            const mountStatus = this._getMountDiagnostic();
            showToast(`${result.message} • Montage : ${mountStatus}`, result.ok ? "success" : "error");
        };

        return BdApi.UI.buildSettingsPanel({
            settings: [
                {
                    type: "category",
                    id: "connection",
                    name: "Connexion StormLink PC (API locale)",
                    collapsible: true,
                    shown: true,
                    settings: [
                        {
                            type: "text",
                            id: "serverUrl",
                            name: "URL du serveur API",
                            note: "Adresse locale de StormLink PC (ou tout serveur compatible, défaut : http://127.0.0.1:26538).",
                            value: this.settings.serverUrl,
                            placeholder: DEFAULT_SERVER_URL
                        },
                        {
                            type: "text",
                            id: "authToken",
                            name: "Token d'authentification (Bearer)",
                            note: "Optionnel. Laisse vide avec StormLink PC.",
                            value: this.settings.authToken,
                            placeholder: "Laisser vide si l'authentification est désactivée"
                        },
                        {
                            type: "button",
                            id: "requestToken",
                            name: "Authentification automatique",
                            note: "Demande un token à un serveur API local protégé (optionnel).",
                            children: "Demander un token",
                            onClick: handleRequestToken
                        },
                        {
                            type: "button",
                            id: "testConnection",
                            name: "Diagnostic",
                            note: "Vérifie immédiatement l'accès au serveur API avec les paramètres actuels.",
                            children: "Tester la connexion",
                            onClick: handleTestConnection
                        }
                    ]
                },
                {
                    type: "category",
                    id: "behavior",
                    name: "Affichage & Comportement",
                    collapsible: true,
                    shown: true,
                    settings: [
                        {
                            type: "number",
                            id: "pollInterval",
                            name: "Intervalle de rafraîchissement (ms)",
                            note: "Fréquence du polling HTTP lorsque WebSocket n'est pas actif (entre 250 et 10000 ms).",
                            value: this.settings.pollInterval,
                            min: MIN_POLL_INTERVAL,
                            max: MAX_POLL_INTERVAL,
                            step: 100
                        },
                        {
                            type: "switch",
                            id: "hideWhenPaused",
                            name: "Masquer en pause",
                            note: "Cache automatiquement le mini-lecteur lorsque la lecture est en pause.",
                            value: this.settings.hideWhenPaused
                        },
                        {
                            type: "switch",
                            id: "showWhenIdle",
                            name: "Afficher quand connecté sans musique (en attente)",
                            note: "Affiche un bandeau compact quand StormLink PC est joignable mais qu'aucun lecteur musical n'est actif.",
                            value: this.settings.showWhenIdle
                        },
                        {
                            type: "switch",
                            id: "musicPlayersOnly",
                            name: "Lecteurs de musique uniquement",
                            note: "Masque automatiquement TikTok, jeux ou vidéos sur Discord (tout en laissant le son jouer sur le PC). Compatible YouTube Music, Spotify, Deezer, Metrolist, SoundCloud, Tidal, etc.",
                            value: this.settings.musicPlayersOnly
                        },
                        {
                            type: "text",
                            id: "favoritePlaylists",
                            name: "Raccourcis playlists (séparés par des virgules)",
                            note: "Boutons rapides dans le panneau file d'attente / playlists pour lancer une playlist sur le téléphone.",
                            value: this.settings.favoritePlaylists,
                            placeholder: "Titres likés, Mix découvertes, Chill"
                        },
                        {
                            type: "switch",
                            id: "useWebSocket",
                            name: "Mises à jour temps réel (WebSocket)",
                            note: "Utilise /api/v1/ws une fois la connexion HTTP confirmée pour réduire les requêtes réseau.",
                            value: this.settings.useWebSocket
                        },
                        {
                            type: "switch",
                            id: "enableDiscordStatus",
                            name: "Statut Discord « Écoute YouTube Music »",
                            note: "Affiche le morceau en cours sur ton profil Discord (LOCAL_ACTIVITY_UPDATE local, aucun token Discord partagé).",
                            value: this.settings.enableDiscordStatus
                        },
                        {
                            type: "switch",
                            id: "dynamicAccentColor",
                            name: "Couleur d'accent dynamique",
                            note: "Adapte automatiquement la couleur du lecteur à la pochette du morceau en cours.",
                            value: this.settings.dynamicAccentColor
                        },
                        {
                            type: "switch",
                            id: "showExtraControls",
                            name: "Barre J'aime / Aléatoire / Répétition / Paroles",
                            note: "Affiche les contrôles secondaires et le bouton paroles synchronisées (LRCLIB).",
                            value: this.settings.showExtraControls
                        },
                        {
                            type: "dropdown",
                            id: "coverClickAction",
                            name: "Action au clic sur la pochette",
                            note: "L'action inverse reste accessible via clic droit ou Ctrl+clic.",
                            value: this.settings.coverClickAction,
                            options: [
                                { label: "Copier le lien du morceau", value: "copy" },
                                { label: "Ouvrir dans le navigateur", value: "open" }
                            ]
                        }
                    ]
                }
            ],
            onChange: (_, id, value) => {
                if (id === "serverUrl" || id === "authToken" || id === "pollInterval" || id === "hideWhenPaused" || id === "showWhenIdle" || id === "musicPlayersOnly" || id === "favoritePlaylists" || id === "useWebSocket" || id === "coverClickAction" || id === "enableDiscordStatus" || id === "dynamicAccentColor" || id === "showExtraControls") {
                    this.updateSetting(id, value);
                }
            }
        });
    }
};
