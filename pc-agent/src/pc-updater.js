"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const LATEST_RELEASE_API = "https://api.github.com/repos/MMRStorm/StormLink/releases/latest";
const ALLOWED_RELEASE_PATH_PREFIX = "/MMRStorm/StormLink/";
const MAX_REDIRECTS = 5;
const ALLOWED_DOWNLOAD_HOSTS = new Set([
    "github.com",
    "api.github.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com"
]);

function normalizeVersion(raw) {
    return String(raw || "").trim().replace(/^v/i, "").split("-")[0];
}

function isNewerVersion(remote, local) {
    const rParts = normalizeVersion(remote).split(".").map((n) => parseInt(n, 10) || 0);
    const lParts = normalizeVersion(local).split(".").map((n) => parseInt(n, 10) || 0);
    const len = Math.max(rParts.length, lParts.length);
    for (let i = 0; i < len; i++) {
        const r = rParts[i] || 0;
        const l = lParts[i] || 0;
        if (r !== l) return r > l;
    }
    return false;
}

function isAllowedDownloadUrl(rawUrl, allowLocalhostForTests = false) {
    if (typeof rawUrl !== "string" || !rawUrl.trim()) return false;
    let parsed;
    try {
        parsed = new URL(rawUrl);
    } catch {
        return false;
    }
    if (parsed.username || parsed.password) return false;
    if (allowLocalhostForTests && parsed.protocol === "http:" && parsed.hostname === "127.0.0.1") {
        return true;
    }
    if (parsed.protocol !== "https:") return false;
    return ALLOWED_DOWNLOAD_HOSTS.has(parsed.hostname.toLowerCase());
}

function isAllowedReleasePageUrl(rawUrl) {
    if (typeof rawUrl !== "string" || !rawUrl.trim()) return false;
    let parsed;
    try {
        parsed = new URL(rawUrl);
    } catch {
        return false;
    }
    if (parsed.protocol !== "https:") return false;
    if (parsed.hostname.toLowerCase() !== "github.com") return false;
    if (parsed.username || parsed.password) return false;
    return parsed.pathname.startsWith(ALLOWED_RELEASE_PATH_PREFIX);
}

function sanitizeExeAssetName(rawName) {
    if (typeof rawName !== "string") return null;
    const trimmed = rawName.trim();
    if (!trimmed || trimmed.includes("..") || trimmed.includes("/") || trimmed.includes("\\")) {
        return null;
    }
    if (path.basename(trimmed) !== trimmed) return null;
    if (!/^[A-Za-z0-9._-]+\.exe$/i.test(trimmed)) return null;
    return trimmed;
}

function parseAssetDigest(digest) {
    if (typeof digest !== "string") return "";
    const match = digest.trim().match(/^sha256:([a-fA-F0-9]{64})$/);
    return match ? match[1].toLowerCase() : "";
}

async function fetchWithValidatedRedirects(initialUrl, fetchOpts, allowLocalhostForTests) {
    let currentUrl = initialUrl;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        if (!isAllowedDownloadUrl(currentUrl, allowLocalhostForTests)) {
            throw new Error("URL de téléchargement non autorisée.");
        }
        const res = await fetch(currentUrl, { ...fetchOpts, redirect: "manual" });
        if (res.status >= 300 && res.status < 400) {
            const loc = res.headers.get("location");
            if (!loc) {
                throw new Error(`Redirection HTTP ${res.status} sans en-tête Location.`);
            }
            const nextUrl = new URL(loc, currentUrl).toString();
            if (!isAllowedDownloadUrl(nextUrl, allowLocalhostForTests)) {
                throw new Error("Redirection de téléchargement non autorisée.");
            }
            if (hop === MAX_REDIRECTS) {
                if (res.body && typeof res.body.cancel === "function") {
                    res.body.cancel().catch(() => {});
                }
                throw new Error("Trop de redirections lors du téléchargement.");
            }
            if (res.body && typeof res.body.cancel === "function") {
                res.body.cancel().catch(() => {});
            }
            currentUrl = nextUrl;
            continue;
        }
        return res;
    }
    throw new Error("Trop de redirections lors du téléchargement.");
}

function detectInstallContext() {
    const portableEnv = process.env.PORTABLE_EXECUTABLE_FILE;
    if (portableEnv && fs.existsSync(portableEnv)) {
        return {
            installMode: "portable",
            portableExePath: portableEnv,
            repoRoot: null
        };
    }

    const candidateRepoRoot = path.resolve(__dirname, "..", "..");
    if (fs.existsSync(path.join(candidateRepoRoot, ".git"))) {
        return {
            installMode: "git",
            portableExePath: null,
            repoRoot: candidateRepoRoot
        };
    }

    return {
        installMode: "source",
        portableExePath: null,
        repoRoot: null
    };
}

function findBetterDiscordPluginPath() {
    const appData = process.env.APPDATA || "";
    if (!appData) return { exists: false, path: "" };
    const pluginPath = path.join(appData, "BetterDiscord", "plugins", "StormLinkControls.plugin.js");
    return {
        exists: fs.existsSync(pluginPath),
        path: pluginPath
    };
}

async function checkLatestRelease(currentVersion, options = {}) {
    const apiUrl = options.apiUrl || LATEST_RELEASE_API;
    const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 12000;
    const allowLocalhost = Boolean(options.allowLocalhostForTests);

    if (!isAllowedDownloadUrl(apiUrl, allowLocalhost)) {
        return { ok: false, error: "URL API de mise à jour refusée.", currentVersion };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
        const res = await fetchWithValidatedRedirects(
            apiUrl,
            {
                method: "GET",
                headers: {
                    Accept: "application/vnd.github+json",
                    "User-Agent": `StormLink-PC/${currentVersion}`
                },
                signal: controller.signal
            },
            allowLocalhost
        );
        if (!res.ok) {
            return {
                ok: false,
                error: `GitHub a répondu HTTP ${res.status}.`,
                currentVersion
            };
        }
        const json = await res.json();
        const latestVersion = normalizeVersion(json.tag_name);
        if (!latestVersion) {
            return {
                ok: false,
                error: "Tag de version introuvable dans la release.",
                currentVersion
            };
        }

        const assets = Array.isArray(json.assets) ? json.assets : [];
        let exeAsset = null;
        let pluginAsset = null;

        for (const asset of assets) {
            if (!asset || typeof asset.name !== "string") continue;
            const url = typeof asset.browser_download_url === "string" ? asset.browser_download_url : "";
            if (!isAllowedDownloadUrl(url, allowLocalhost)) continue;

            const safeExeName = sanitizeExeAssetName(asset.name);
            if (safeExeName) {
                const info = {
                    name: safeExeName,
                    downloadUrl: url,
                    size: Number(asset.size) || 0,
                    sha256: parseAssetDigest(asset.digest)
                };
                if (!exeAsset || /stormlink-pc/i.test(safeExeName)) {
                    exeAsset = info;
                }
            } else if (asset.name === "StormLinkControls.plugin.js") {
                pluginAsset = {
                    name: asset.name,
                    downloadUrl: url,
                    size: Number(asset.size) || 0,
                    sha256: parseAssetDigest(asset.digest)
                };
            }
        }

        const releaseUrl = typeof json.html_url === "string" && isAllowedReleasePageUrl(json.html_url)
            ? json.html_url
            : "https://github.com/MMRStorm/StormLink/releases/latest";

        const releaseNotes = typeof json.body === "string"
            ? json.body.replace(/\r\n/g, "\n").trim().slice(0, 320)
            : "";

        return {
            ok: true,
            currentVersion,
            latestVersion,
            hasUpdate: isNewerVersion(latestVersion, currentVersion),
            exeAsset,
            pluginAsset,
            releaseUrl,
            releaseNotes
        };
    } catch (err) {
        const msg = err && err.name === "AbortError"
            ? "Délai dépassé lors de la vérification GitHub."
            : (err && err.message && /non autorisée|Redirection/i.test(err.message)
                ? err.message
                : "Impossible de contacter GitHub Releases.");
        return {
            ok: false,
            error: msg,
            currentVersion
        };
    } finally {
        clearTimeout(timer);
    }
}

async function closeWriteStreamSafe(stream) {
    if (!stream || stream.closed) return;
    await new Promise((resolve) => {
        stream.once("close", resolve);
        stream.destroy();
    });
}

async function downloadAssetToFile(url, destPath, options = {}) {
    const allowLocalhost = Boolean(options.allowLocalhostForTests);
    const minBytes = Number(options.minBytes) >= 0 ? Number(options.minBytes) : 1024;
    const requireSha256 = options.requireSha256 !== false;
    const expectedSha256 = typeof options.expectedSha256 === "string"
        ? options.expectedSha256.trim().toLowerCase()
        : "";
    const onProgress = typeof options.onProgress === "function" ? options.onProgress : null;
    const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 120000;

    if (!isAllowedDownloadUrl(url, allowLocalhost)) {
        throw new Error("URL de téléchargement non autorisée.");
    }
    if (requireSha256 && !/^[a-f0-9]{64}$/.test(expectedSha256)) {
        throw new Error("Empreinte SHA-256 manquante ou invalide pour cette release.");
    }

    const dir = path.dirname(destPath);
    fs.mkdirSync(dir, { recursive: true });
    const partPath = `${destPath}.part`;
    if (fs.existsSync(partPath)) {
        fs.unlinkSync(partPath);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let out = null;

    try {
        const res = await fetchWithValidatedRedirects(
            url,
            {
                method: "GET",
                headers: {
                    "User-Agent": `StormLink-PC/${options.currentVersion || "2.3.0"}`
                },
                signal: controller.signal
            },
            allowLocalhost
        );

        if (!res.ok || !res.body) {
            throw new Error(`Téléchargement échoué (HTTP ${res.status}).`);
        }

        const totalBytes = Number(res.headers.get("content-length")) || Number(options.expectedSize) || 0;
        const hash = crypto.createHash("sha256");
        out = fs.createWriteStream(partPath);
        const reader = res.body.getReader();

        let downloadedBytes = 0;
        let lastPercent = -1;

        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            const chunk = Buffer.from(value);
            hash.update(chunk);
            if (!out.write(chunk)) {
                await new Promise((resolve) => out.once("drain", resolve));
            }
            downloadedBytes += chunk.length;
            if (onProgress && totalBytes > 0) {
                const percent = Math.max(0, Math.min(100, Math.floor((downloadedBytes * 100) / totalBytes)));
                if (percent !== lastPercent) {
                    lastPercent = percent;
                    onProgress({ percent, downloadedBytes, totalBytes });
                }
            }
        }
        await new Promise((resolve, reject) => {
            out.end((err) => (err ? reject(err) : resolve()));
        });
        await closeWriteStreamSafe(out);
        out = null;

        if (downloadedBytes < minBytes) {
            throw new Error("Fichier téléchargé incomplet ou trop petit.");
        }

        const actualSha256 = hash.digest("hex").toLowerCase();
        if (expectedSha256 && actualSha256 !== expectedSha256) {
            throw new Error("Vérification d'intégrité SHA-256 échouée.");
        }

        if (fs.existsSync(destPath)) {
            fs.unlinkSync(destPath);
        }
        fs.renameSync(partPath, destPath);
        if (onProgress) {
            onProgress({ percent: 100, downloadedBytes, totalBytes: totalBytes || downloadedBytes });
        }
        return { path: destPath, size: downloadedBytes, sha256: actualSha256 };
    } catch (err) {
        if (out) {
            await closeWriteStreamSafe(out);
            out = null;
        }
        if (fs.existsSync(partPath)) {
            try { fs.unlinkSync(partPath); } catch { /* ignore */ }
        }
        throw err;
    } finally {
        clearTimeout(timer);
    }
}

async function syncBetterDiscordPlugin(pluginAsset, targetPath, options = {}) {
    if (!pluginAsset || !pluginAsset.downloadUrl || !targetPath) {
        return { updated: false, reason: "missing_asset_or_path" };
    }
    const tmpDir = path.join(os.tmpdir(), "stormlink-update");
    const tmpFile = path.join(tmpDir, "StormLinkControls.plugin.js");
    const stageTarget = `${targetPath}.part`;
    try {
        await downloadAssetToFile(pluginAsset.downloadUrl, tmpFile, {
            ...options,
            expectedSha256: pluginAsset.sha256,
            expectedSize: pluginAsset.size,
            minBytes: 1024
        });

        const content = fs.readFileSync(tmpFile, "utf8");
        if (!/^\uFEFF?\s*\/\*\*[\s\S]*?@name\s+StormLinkControls\b/.test(content)) {
            throw new Error("En-tête du plugin BetterDiscord invalide.");
        }

        fs.mkdirSync(path.dirname(targetPath), { recursive: true });
        fs.writeFileSync(stageTarget, content.replace(/^\uFEFF/, ""), "utf8");
        fs.renameSync(stageTarget, targetPath);
        return { updated: true, path: targetPath };
    } finally {
        if (fs.existsSync(stageTarget)) {
            try { fs.unlinkSync(stageTarget); } catch { /* ignore */ }
        }
        if (fs.existsSync(tmpFile)) {
            try { fs.unlinkSync(tmpFile); } catch { /* ignore */ }
        }
    }
}

function buildPortableUpdateScript() {
    // Strictly reads SL_SRC, SL_DST, SL_PID from child environment (zero string interpolation).
    const lines = [
        "@echo off",
        "chcp 65001 >NUL",
        "setlocal enableextensions",
        "set \"BAK=%SL_DST%.bak\"",
        "set /a TRIES=0",
        ":wait_loop",
        "tasklist /FI \"PID eq %SL_PID%\" /FO CSV /NH 2>NUL | findstr /R /C:\",\\\"%SL_PID%\\\",\" >NUL",
        "if errorlevel 1 goto apply",
        "set /a TRIES+=1",
        "if %TRIES% GEQ 30 goto apply",
        "timeout /t 1 /nobreak >NUL",
        "goto wait_loop",
        ":apply",
        "if exist \"%BAK%\" del /f /q \"%BAK%\" >NUL 2>&1",
        "if exist \"%SL_DST%\" move /y \"%SL_DST%\" \"%BAK%\" >NUL 2>&1",
        "move /y \"%SL_SRC%\" \"%SL_DST%\" >NUL 2>&1",
        "if errorlevel 1 (",
        "  if exist \"%BAK%\" move /y \"%BAK%\" \"%SL_DST%\" >NUL 2>&1",
        "  set \"RC=1\"",
        "  goto cleanup",
        ")",
        "if exist \"%BAK%\" del /f /q \"%BAK%\" >NUL 2>&1",
        "start \"\" \"%SL_DST%\"",
        "set \"RC=0\"",
        ":cleanup",
        "del /f /q \"%~f0\" >NUL 2>&1",
        "exit /b %RC%"
    ];
    return lines.join("\r\n") + "\r\n";
}

function installPortableUpdate(downloadedExePath, targetPortableExePath, currentPid) {
    if (!downloadedExePath || !targetPortableExePath) {
        throw new Error("Chemin de mise à jour portable invalide.");
    }
    if (/[\r\n]/.test(downloadedExePath) || /[\r\n]/.test(targetPortableExePath)) {
        throw new Error("Chemin de mise à jour invalide.");
    }
    const pid = Number(currentPid);
    if (!Number.isInteger(pid) || pid <= 0) {
        throw new Error("PID invalide pour la mise à jour portable.");
    }

    const workDir = path.join(os.tmpdir(), "stormlink-update");
    fs.mkdirSync(workDir, { recursive: true });
    const scriptPath = path.join(workDir, "apply-update.cmd");
    fs.writeFileSync(scriptPath, buildPortableUpdateScript(), "utf8");

    const child = spawn("cmd.exe", ["/c", scriptPath], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
        env: {
            ...process.env,
            SL_SRC: downloadedExePath,
            SL_DST: targetPortableExePath,
            SL_PID: String(pid)
        }
    });
    child.unref();
    return { scheduled: true, scriptPath };
}

module.exports = {
    LATEST_RELEASE_API,
    isNewerVersion,
    isAllowedDownloadUrl,
    isAllowedReleasePageUrl,
    sanitizeExeAssetName,
    detectInstallContext,
    findBetterDiscordPluginPath,
    checkLatestRelease,
    downloadAssetToFile,
    syncBetterDiscordPlugin,
    buildPortableUpdateScript,
    installPortableUpdate
};
