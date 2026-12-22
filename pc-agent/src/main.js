"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const { app, BrowserWindow, clipboard, desktopCapturer, ipcMain, Menu, nativeImage, session, shell, Tray } = require("electron");
const QRCode = require("qrcode");
const pkg = require("../package.json");
const { LocalDiscordApiServer } = require("./local-api");
const { LanDiscoveryAndSignalServer } = require("./lan-server");
const {
    detectInstallContext,
    findBetterDiscordPluginPath,
    checkLatestRelease,
    downloadAssetToFile,
    syncBetterDiscordPlugin,
    installPortableUpdate,
    isAllowedReleasePageUrl,
    sanitizeExeAssetName
} = require("./pc-updater");

const DEFAULT_CONFIG = {
    deviceId: "",
    deviceName: os.hostname() || "StormLink-PC",
    signalUrl: "",
    signalSecret: "",
    localApiPort: 26538,
    lanSignalPort: 26539,
    stunUrls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"],
    turnUrl: "",
    turnUsername: "",
    turnCredential: "",
    trustedDevices: [],
    audioOutputVolume: 100,
    audioOutputMuted: false,
    audioBufferMs: 250,
    allowPcAudioStream: true,
    openAtLogin: false
};

let mainWindow = null;
let tray = null;
let localApi = null;
let lanServer = null;
let config = null;
let isQuitting = false;
let loopbackMuteLocal = false;
let lastUpdateCheck = null;
let isUpdating = false;
const startHidden = process.argv.includes("--hidden");
const qaSmokeMode = process.argv.includes("--qa-smoke");
const captureArg = process.argv.find((a) => a.startsWith("--capture-screenshots="));
const captureDir = captureArg ? captureArg.slice("--capture-screenshots=".length) : "";

function getConfigPath() {
    return path.join(app.getPath("userData"), "config.json");
}

function loadConfig() {
    const file = getConfigPath();
    let saved = {};
    try {
        if (fs.existsSync(file)) {
            saved = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
        }
    } catch {
        saved = {};
    }
    config = {
        ...DEFAULT_CONFIG,
        ...saved,
        trustedDevices: Array.isArray(saved.trustedDevices) ? saved.trustedDevices : []
    };
    let changed = false;
    if (!config.deviceId) {
        config.deviceId = `pc-${crypto.randomUUID()}`;
        changed = true;
    }
    if (!config.signalSecret) {
        config.signalSecret = crypto.randomBytes(24).toString("hex");
        changed = true;
    }
    if (changed) {
        saveConfig();
    }
    return config;
}

function saveConfig() {
    try {
        const file = getConfigPath();
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(config, null, 2), "utf8");
    } catch {
        // Ignore write errors
    }
}

function applyLoginItem(enabled) {
    try {
        app.setLoginItemSettings({
            openAtLogin: Boolean(enabled),
            args: ["--hidden"]
        });
    } catch {
        // Ignore on unsupported dev environments
    }
}

function crc32(buf) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < buf.length; i++) {
        c ^= buf[i];
        for (let k = 0; k < 8; k++) {
            c = (c >>> 1) ^ (0xEDB88320 & -(c & 1));
        }
    }
    return (c ^ 0xFFFFFFFF) >>> 0;
}

function pngChunk(type, data) {
    const typeBuf = Buffer.from(type, "ascii");
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcInput = Buffer.concat([typeBuf, data]);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(crcInput), 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function createTrayIcon() {
    // Pure Node 32x32 RGBA PNG (Ler DA: #0B0D0C rounded square, #10B981 border & play emblem)
    const size = 32;
    const raw = Buffer.alloc((size * 4 + 1) * size);
    const rOuter = 7;
    const rInner = 5;

    const insideRounded = (x, y, pad, rad) => {
        const dx = Math.max(pad + rad - x, 0, x - (size - 1 - pad - rad));
        const dy = Math.max(pad + rad - y, 0, y - (size - 1 - pad - rad));
        return dx * dx + dy * dy <= rad * rad && x >= pad && x <= size - 1 - pad && y >= pad && y <= size - 1 - pad;
    };

    const insideTriangle = (x, y) => {
        if (x < 12 || x > 23) return false;
        const t = (x - 12) / 11;
        const yMin = 9.5 + t * 6.5;
        const yMax = 22.5 - t * 6.5;
        return y >= yMin && y <= yMax;
    };

    for (let y = 0; y < size; y++) {
        const rowStart = y * (size * 4 + 1);
        raw[rowStart] = 0;
        for (let x = 0; x < size; x++) {
            const p = rowStart + 1 + x * 4;
            if (!insideRounded(x, y, 0, rOuter)) {
                raw[p] = 0; raw[p + 1] = 0; raw[p + 2] = 0; raw[p + 3] = 0;
            } else if (insideTriangle(x, y)) {
                raw[p] = 16; raw[p + 1] = 185; raw[p + 2] = 129; raw[p + 3] = 255; // #10B981
            } else if (!insideRounded(x, y, 2, rInner)) {
                raw[p] = 16; raw[p + 1] = 185; raw[p + 2] = 129; raw[p + 3] = 255; // #10B981 rim
            } else {
                raw[p] = 11; raw[p + 1] = 13; raw[p + 2] = 12; raw[p + 3] = 255;   // #0B0D0C
            }
        }
    }

    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(size, 0);
    ihdr.writeUInt32BE(size, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // RGBA
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;

    const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const idat = zlib.deflateSync(raw);
    const png = Buffer.concat([sig, pngChunk("IHDR", ihdr), pngChunk("IDAT", idat), pngChunk("IEND", Buffer.alloc(0))]);
    return nativeImage.createFromBuffer(png);
}

function showMainWindow() {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
}

function createWindow(icon) {
    mainWindow = new BrowserWindow({
        width: 500,
        height: 760,
        minWidth: 380,
        minHeight: 600,
        backgroundColor: "#000000",
        title: "StormLink PC",
        icon,
        show: (qaSmokeMode || Boolean(captureDir)) ? false : !startHidden,
        autoHideMenuBar: true,
        webPreferences: {
            preload: path.join(__dirname, "preload.js"),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            backgroundThrottling: false
        }
    });

    if (qaSmokeMode) {
        runQaSmokeChecks(mainWindow);
    } else if (captureDir) {
        runScreenshotCapture(mainWindow, captureDir);
    }

    mainWindow.loadFile(path.join(__dirname, "renderer", "index.html"));

    mainWindow.on("close", (event) => {
        if (!isQuitting) {
            event.preventDefault();
            mainWindow.hide();
        }
    });
}

function runQaSmokeChecks(win) {
    const consoleErrors = [];
    win.webContents.on("console-message", (_, level, message, line, sourceId) => {
        if (level >= 2) {
            consoleErrors.push(`[level=${level}] ${message} (${sourceId}:${line})`);
        }
    });
    win.webContents.on("did-fail-load", (_, errorCode, errorDesc) => {
        console.error(`[E2E FAIL] did-fail-load ${errorCode}: ${errorDesc}`);
        isQuitting = true;
        app.exit(1);
    });
    win.webContents.on("render-process-gone", (_, details) => {
        console.error(`[E2E FAIL] render-process-gone: ${details.reason}`);
        isQuitting = true;
        app.exit(1);
    });

    win.webContents.once("did-finish-load", async () => {
        try {
            await new Promise((r) => setTimeout(r, 350));
            const results = await win.webContents.executeJavaScript(`
                (async () => {
                    const checks = [];
                    const assert = (cond, msg) => {
                        if (!cond) throw new Error(msg);
                        checks.push("[E2E PASS] " + msg);
                    };

                    assert(typeof window.stormLink === "object" && window.stormLink !== null, "window.stormLink exposed from sandboxed preload");
                    assert(typeof window.StormAdpcm === "object" && window.StormAdpcm !== null, "window.StormAdpcm loaded in renderer");

                    // 0. Fresh userData auto-generates pairing key for instant Wi-Fi plug-and-play
                    const initialCfg = await window.stormLink.getConfig();
                    assert(typeof initialCfg.signalSecret === "string" && initialCfg.signalSecret.length >= 32, "Pairing key auto-generated on first launch");

                    // 1. Real click on QR Code button (works immediately with no manual setup!)
                    const btnQr = document.getElementById("btn-show-qr");
                    const modal = document.getElementById("qr-modal");
                    const qrImg = document.getElementById("qr-image");
                    btnQr.click();
                    await new Promise((r) => setTimeout(r, 400));
                    assert(!modal.classList.contains("hidden"), "QR modal opens on #btn-show-qr click");
                    assert(qrImg.src.startsWith("data:image/png;base64,"), "QR image uses generated PNG data URL");
                    assert(qrImg.complete && qrImg.naturalWidth >= 200, "QR PNG image decoded (width=" + qrImg.naturalWidth + ")");

                    // 2. Real click on Close QR button
                    document.getElementById("btn-close-qr").click();
                    await new Promise((r) => setTimeout(r, 100));
                    assert(modal.classList.contains("hidden"), "QR modal closes on #btn-close-qr click");

                    // 3. Real click on Copy Secret button
                    const btnCopy = document.getElementById("btn-copy-secret");
                    btnCopy.click();
                    await new Promise((r) => setTimeout(r, 200));
                    assert(btnCopy.textContent === "Copié !", "Copy button confirms copy (text=" + btnCopy.textContent + ")");

                    // 4. Real click on PC Mute toggle twice
                    const btnMute = document.getElementById("btn-pc-mute");
                    btnMute.click();
                    await new Promise((r) => setTimeout(r, 150));
                    assert(btnMute.textContent === "Son PC : Muet", "PC mute toggles to Muet");
                    btnMute.click();
                    await new Promise((r) => setTimeout(r, 150));
                    assert(btnMute.textContent === "Son PC : Actif", "PC mute toggles back to Actif");

                    // 5. Anti-dropout buffer slider updates UI and persists config
                    const bufferSlider = document.getElementById("pc-buffer");
                    const bufferLabel = document.getElementById("pc-buffer-label");
                    assert(Boolean(bufferSlider && bufferLabel), "Anti-dropout buffer controls exist");
                    bufferSlider.value = "400";
                    bufferSlider.dispatchEvent(new Event("input"));
                    bufferSlider.dispatchEvent(new Event("change"));
                    await new Promise((r) => setTimeout(r, 200));
                    assert(bufferLabel.textContent === "400 ms", "Buffer label updates to 400 ms (got " + bufferLabel.textContent + ")");
                    const savedCfg = await window.stormLink.getConfig();
                    assert(savedCfg.audioBufferMs === 400, "Buffer config persisted (got " + savedCfg.audioBufferMs + ")");

                    // 6. 3-mode segmented switcher (Tel->PC, PC->Tel, Partagé à 2)
                    const btnModePhone = document.getElementById("mode-phone-to-pc");
                    const btnModePc = document.getElementById("mode-pc-to-phone");
                    const btnModeShared = document.getElementById("mode-shared");
                    const modeHint = document.getElementById("mode-hint");
                    assert(Boolean(btnModePhone && btnModePc && btnModeShared && modeHint), "3-mode switcher elements exist");
                    assert(btnModePhone.classList.contains("active"), "Default mode is Tel -> PC");
                    btnModeShared.click();
                    await new Promise((r) => setTimeout(r, 150));
                    assert(btnModeShared.classList.contains("active"), "Clicking Partagé à 2 activates it");
                    assert(modeHint.textContent.includes("2"), "Mode hint explains shared listening (" + modeHint.textContent + ")");
                    btnModePhone.click();
                    await new Promise((r) => setTimeout(r, 150));
                    assert(btnModePhone.classList.contains("active"), "Clicking Tel -> PC switches back");
                    const allowPcCheck = document.getElementById("input-allow-pc-stream");
                    assert(Boolean(allowPcCheck && allowPcCheck.checked === true), "Allow remote PC audio checkbox exists and defaults true");
                    assert(btnModePhone.textContent.trim() === "Tel → PC" && btnModePc.textContent.trim() === "PC → Tel" && btnModeShared.textContent.trim() === "Partagé à 2", "Mode button labels are clear and generic");
                    const remoteBadge = document.getElementById("badge-remote");
                    assert(Boolean(remoteBadge && remoteBadge.textContent.includes("Serveur distant")), "Remote server badge uses neutral wording");

                    // 7. Ler DA visual contract checks
                    const bodyBg = getComputedStyle(document.body).backgroundColor;
                    assert(bodyBg === "rgb(0, 0, 0)", "Canvas background is pure black #000000 (got " + bodyBg + ")");
                    const firstCard = document.querySelector(".ler-card");
                    assert(Boolean(firstCard && getComputedStyle(firstCard).borderTopLeftRadius === "22px"), "Liquid Glass card radius is 22px");
                    const primaryBtn = document.querySelector(".ler-btn-primary");
                    assert(Boolean(primaryBtn && parseFloat(getComputedStyle(primaryBtn).borderTopLeftRadius) >= 999), "Tactile Bevel primary button is full-pill");
                    const firstInput = document.querySelector(".ler-input");
                    assert(Boolean(firstInput && getComputedStyle(firstInput).borderTopLeftRadius === "14px"), "Inner input radius is 14px");
                    if (!window.matchMedia("(hover: none)").matches && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
                        firstCard.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 120, clientY: 60 }));
                        assert(Boolean(firstCard.style.getPropertyValue("--mx") && firstCard.style.getPropertyValue("--my")), "Cursor halo sets --mx/--my on pointermove");
                    } else {
                        checks.push("[E2E PASS] Cursor halo skipped cleanly on headless/touch environment");
                    }

                    // 8. PC Auto-Updater IPC & UI contract checks
                    const appInfo = await window.stormLink.getAppInfo();
                    assert(Boolean(appInfo && typeof appInfo.version === "string" && appInfo.disableAutoUpdateCheck === true), "getAppInfo returns version and disables offline startup check");
                    const versionLabel = document.getElementById("app-version-label");
                    assert(Boolean(versionLabel && versionLabel.textContent.includes("StormLink PC v")), "Version card displays current PC version (" + (versionLabel ? versionLabel.textContent : "missing") + ")");
                    const btnCheckUpdates = document.getElementById("btn-check-updates");
                    assert(Boolean(btnCheckUpdates && parseFloat(getComputedStyle(btnCheckUpdates).borderTopLeftRadius) >= 999), "Check updates button exists and is full-pill");

                    return checks;
                })();
            `);

            for (const line of results) console.log(line);

            const fatalErrors = consoleErrors.filter((e) =>
                e.includes("Unable to load preload script") ||
                e.includes("Uncaught") ||
                e.includes("TypeError") ||
                e.includes("ReferenceError") ||
                e.includes("SyntaxError")
            );
            if (fatalErrors.length > 0) {
                console.error("[E2E FAIL] Fatal renderer/preload console errors:");
                for (const err of fatalErrors) console.error("  " + err);
                isQuitting = true;
                app.exit(1);
                return;
            }
            console.log("[E2E PASS] ZERO fatal console/preload errors");
            console.log("[E2E PASS] ALL");
            isQuitting = true;
            app.quit();
        } catch (err) {
            console.error("[E2E FAIL]", err && err.message ? err.message : err);
            if (consoleErrors.length > 0) {
                console.error("[E2E FAIL] Console errors observed:", consoleErrors);
            }
            isQuitting = true;
            app.exit(1);
        }
    });
}

function runScreenshotCapture(win, targetDir) {
    win.webContents.once("did-finish-load", async () => {
        try {
            fs.mkdirSync(targetDir, { recursive: true });
            await new Promise((r) => setTimeout(r, 450));
            win.setContentSize(500, 760);
            await win.webContents.executeJavaScript(`
                (() => {
                    const p2p = document.getElementById("badge-p2p");
                    const rem = document.getElementById("badge-remote");
                    rem.textContent = "Serveur distant : Connecté";
                    rem.className = "ler-badge badge online";
                    p2p.textContent = "P2P Direct (LAN) • Android";
                    p2p.className = "ler-badge badge online";
                    document.getElementById("np-title").textContent = "Midnight City";
                    document.getElementById("np-artist").textContent = "M83 — YouTube Music";
                    document.getElementById("np-audio-stat").textContent = "Audio P2P LAN • Opus 128 kbps • Tampon 240/250 ms • 0 coupure(s)";
                    const card = document.querySelector(".ler-card");
                    if (card) { card.style.setProperty("--mx", "34%"); card.style.setProperty("--my", "42%"); }
                    const list = document.getElementById("trusted-list");
                    list.innerHTML = '<li class="ler-well trusted-item"><span class="trusted-item-label">Android Phone (8f3a1c2d…)</span><button type="button" class="ler-btn ler-btn-danger ler-btn-sm">Révoquer</button></li>';
                })();
            `);
            await new Promise((r) => setTimeout(r, 300));
            const imgDesktop = await win.webContents.capturePage();
            fs.writeFileSync(path.join(targetDir, "pc-agent-demo.png"), imgDesktop.toPNG());

            await win.webContents.executeJavaScript(`
                (async () => {
                    document.getElementById("btn-show-qr").click();
                    const img = document.getElementById("qr-image");
                    const skel = document.getElementById("qr-skeleton");
                    const deadline = Date.now() + 6000;
                    while (Date.now() < deadline) {
                        if (skel.classList.contains("hidden") && !img.classList.contains("hidden") && img.complete && img.naturalWidth >= 200) {
                            break;
                        }
                        await new Promise((r) => setTimeout(r, 80));
                    }
                    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
                    return {
                        skelHidden: skel.classList.contains("hidden"),
                        imgW: img.naturalWidth,
                        errText: document.getElementById("qr-error").textContent
                    };
                })()
            `).then((st) => console.log("[CAPTURE QR STATE]", JSON.stringify(st)));
            await new Promise((r) => setTimeout(r, 200));
            const imgQr = await win.webContents.capturePage();
            fs.writeFileSync(path.join(targetDir, "pc-agent-qr.png"), imgQr.toPNG());

            await win.webContents.executeJavaScript(`document.getElementById("btn-close-qr").click();`);
            win.setContentSize(390, 780);
            await new Promise((r) => setTimeout(r, 350));
            const imgMobile = await win.webContents.capturePage();
            fs.writeFileSync(path.join(targetDir, "pc-agent-mobile.png"), imgMobile.toPNG());

            await win.webContents.executeJavaScript(`
                (() => {
                    const banner = document.getElementById("update-banner");
                    document.getElementById("update-banner-title").textContent = "StormLink PC v2.4.0 est disponible";
                    document.getElementById("update-banner-notes").textContent = "Correctifs audio et amélioration du tampon anti-coupures.";
                    document.getElementById("update-progress-wrap").classList.remove("hidden");
                    document.getElementById("update-progress-fill").style.width = "64%";
                    document.getElementById("update-progress-label").textContent = "64%";
                    document.getElementById("update-plugin-row").classList.remove("hidden");
                    document.getElementById("btn-install-update").textContent = "Mettre à jour & Redémarrer (v2.4.0)";
                    banner.classList.remove("hidden");
                    window.scrollTo(0, 0);
                })();
            `);
            await new Promise((r) => setTimeout(r, 250));
            const imgUpdate = await win.webContents.capturePage();
            fs.writeFileSync(path.join(targetDir, "pc-agent-update.png"), imgUpdate.toPNG());

            await win.webContents.executeJavaScript(`
                (() => {
                    document.getElementById("update-banner").classList.add("hidden");
                    window.scrollTo(0, document.body.scrollHeight);
                })();
            `);
            await new Promise((r) => setTimeout(r, 250));
            const imgBottom = await win.webContents.capturePage();
            fs.writeFileSync(path.join(targetDir, "pc-agent-version.png"), imgBottom.toPNG());

            console.log("[CAPTURE OK] Saved screenshots to", targetDir);
            isQuitting = true;
            app.quit();
        } catch (err) {
            console.error("[CAPTURE FAIL]", err);
            isQuitting = true;
            app.exit(1);
        }
    });
}

function setupTray(icon) {
    tray = new Tray(icon);
    tray.setToolTip("StormLink PC — En attente");
    const menu = Menu.buildFromTemplate([
        {
            label: "Ouvrir StormLink PC",
            click: () => showMainWindow()
        },
        {
            label: "Vérifier les mises à jour",
            click: () => {
                showMainWindow();
                if (mainWindow && !mainWindow.isDestroyed()) {
                    mainWindow.webContents.send("updater:trigger-check");
                }
            }
        },
        { type: "separator" },
        {
            label: "Quitter",
            click: () => {
                isQuitting = true;
                app.quit();
            }
        }
    ]);
    tray.setContextMenu(menu);
    tray.on("click", () => showMainWindow());
    tray.on("double-click", () => showMainWindow());
}

function setupIpc() {
    ipcMain.handle("config:get", () => config);

    ipcMain.handle("config:save", (_, patch) => {
        if (!patch || typeof patch !== "object") return config;
        config = {
            ...config,
            signalUrl: typeof patch.signalUrl === "string" ? patch.signalUrl.trim() : config.signalUrl,
            signalSecret: typeof patch.signalSecret === "string" ? patch.signalSecret.trim() : config.signalSecret,
            turnUrl: typeof patch.turnUrl === "string" ? patch.turnUrl.trim() : config.turnUrl,
            turnUsername: typeof patch.turnUsername === "string" ? patch.turnUsername.trim() : config.turnUsername,
            turnCredential: typeof patch.turnCredential === "string" ? patch.turnCredential.trim() : config.turnCredential,
            audioOutputVolume: Number.isFinite(Number(patch.audioOutputVolume))
                ? Math.max(0, Math.min(100, Math.round(Number(patch.audioOutputVolume))))
                : config.audioOutputVolume,
            audioOutputMuted: typeof patch.audioOutputMuted === "boolean"
                ? patch.audioOutputMuted
                : config.audioOutputMuted,
            audioBufferMs: Number.isFinite(Number(patch.audioBufferMs))
                ? Math.max(60, Math.min(1000, Math.round(Number(patch.audioBufferMs))))
                : config.audioBufferMs,
            allowPcAudioStream: typeof patch.allowPcAudioStream === "boolean"
                ? patch.allowPcAudioStream
                : config.allowPcAudioStream,
            openAtLogin: typeof patch.openAtLogin === "boolean"
                ? patch.openAtLogin
                : config.openAtLogin
        };
        saveConfig();
        if (lanServer) {
            lanServer.setSecret(config.signalSecret);
        }
        if (typeof patch.openAtLogin === "boolean") {
            applyLoginItem(config.openAtLogin);
        }
        return config;
    });

    ipcMain.handle("clipboard:copy-secret", () => {
        if (!config || !config.signalSecret) return false;
        clipboard.writeText(config.signalSecret);
        return true;
    });

    ipcMain.handle("qr:generate", async () => {
        if (!config || !config.signalSecret) {
            return { ok: false, error: "SIGNAL_SECRET vide." };
        }
        const payload = {
            s: config.signalSecret
        };
        if (config.signalUrl) payload.u = config.signalUrl;
        if (config.turnUrl) payload.tu = config.turnUrl;
        if (config.turnUsername) payload.tn = config.turnUsername;
        if (config.turnCredential) payload.tp = config.turnCredential;

        try {
            const dataUrl = await QRCode.toDataURL(JSON.stringify(payload), {
                width: 260,
                margin: 2,
                errorCorrectionLevel: "M",
                color: { dark: "#111214", light: "#FFFFFF" }
            });
            return { ok: true, dataUrl };
        } catch (err) {
            return { ok: false, error: err.message };
        }
    });

    ipcMain.handle("login-item:set", (_, enabled) => {
        config.openAtLogin = Boolean(enabled);
        saveConfig();
        applyLoginItem(config.openAtLogin);
        return config.openAtLogin;
    });

    ipcMain.handle("devices:trust", (_, device) => {
        if (!device || !device.deviceId) return config.trustedDevices;
        const exists = config.trustedDevices.some((d) => d.deviceId === device.deviceId);
        if (!exists) {
            config.trustedDevices.push({
                deviceId: String(device.deviceId),
                deviceName: String(device.deviceName || "Android"),
                approvedAt: new Date().toISOString()
            });
            saveConfig();
        }
        return config.trustedDevices;
    });

    ipcMain.handle("devices:revoke", (_, deviceId) => {
        config.trustedDevices = config.trustedDevices.filter((d) => d.deviceId !== deviceId);
        saveConfig();
        return config.trustedDevices;
    });

    ipcMain.handle("capture:set-mute-local", (_, mute) => {
        loopbackMuteLocal = Boolean(mute);
        return loopbackMuteLocal;
    });

    ipcMain.handle("app:info", () => {
        const ctx = detectInstallContext();
        const bd = findBetterDiscordPluginPath();
        return {
            version: pkg.version,
            installMode: ctx.installMode,
            betterDiscordPluginInstalled: bd.exists,
            disableAutoUpdateCheck: qaSmokeMode || Boolean(captureDir)
        };
    });

    ipcMain.handle("updater:check", async () => {
        const ctx = detectInstallContext();
        const bd = findBetterDiscordPluginPath();
        const result = await checkLatestRelease(pkg.version);
        if (result.ok) {
            lastUpdateCheck = result;
        }
        return {
            ...result,
            installMode: ctx.installMode,
            betterDiscordPluginInstalled: bd.exists
        };
    });

    ipcMain.handle("updater:open-release", async (_, url) => {
        const target = typeof url === "string" && isAllowedReleasePageUrl(url)
            ? url
            : "https://github.com/MMRStorm/StormLink/releases/latest";
        await shell.openExternal(target);
        return true;
    });

    ipcMain.handle("updater:install", async (event, opts) => {
        if (isUpdating) {
            return { ok: false, error: "Une mise à jour est déjà en cours." };
        }
        const ctx = detectInstallContext();
        const bd = findBetterDiscordPluginPath();
        const sendProgress = (payload) => {
            if (!event.sender.isDestroyed()) {
                event.sender.send("updater:progress", payload);
            }
        };

        let check = lastUpdateCheck;
        if (!check || !check.hasUpdate) {
            check = await checkLatestRelease(pkg.version);
            if (check.ok) lastUpdateCheck = check;
        }
        if (!check || !check.ok || !check.hasUpdate) {
            return { ok: false, error: (check && check.error) || "Aucune nouvelle version disponible." };
        }

        isUpdating = true;
        let pluginUpdated = false;
        try {
            if (opts && opts.updateDiscordPlugin && check.pluginAsset && bd.exists) {
                sendProgress({ stage: "plugin", percent: 5, message: "Mise à jour du plugin BetterDiscord…" });
                const pRes = await syncBetterDiscordPlugin(check.pluginAsset, bd.path, {
                    currentVersion: pkg.version,
                    onProgress: ({ percent }) => {
                        sendProgress({
                            stage: "plugin",
                            percent: Math.min(20, Math.round(percent * 0.2)),
                            message: `Mise à jour du plugin BetterDiscord… ${percent}%`
                        });
                    }
                });
                pluginUpdated = pRes.updated;
            }

            if (!check.exeAsset) {
                return {
                    ok: true,
                    action: "open_release",
                    pluginUpdated,
                    releaseUrl: check.releaseUrl,
                    message: "Exécutable introuvable dans cette release — ouverture de GitHub Releases."
                };
            }

            const safeExeName = sanitizeExeAssetName(check.exeAsset.name);
            if (!safeExeName) {
                return { ok: false, pluginUpdated, error: "Nom d'exécutable de release invalide." };
            }
            const isPortable = ctx.installMode === "portable" && Boolean(ctx.portableExePath);
            const destPath = isPortable
                ? path.join(os.tmpdir(), "stormlink-update", safeExeName)
                : path.join(app.getPath("downloads"), safeExeName);

            sendProgress({ stage: "download", percent: pluginUpdated ? 20 : 0, message: `Téléchargement de v${check.latestVersion}…` });
            await downloadAssetToFile(check.exeAsset.downloadUrl, destPath, {
                currentVersion: pkg.version,
                expectedSha256: check.exeAsset.sha256,
                expectedSize: check.exeAsset.size,
                minBytes: 1024 * 1024,
                onProgress: ({ percent }) => {
                    const scaled = pluginUpdated ? 20 + Math.round(percent * 0.78) : Math.round(percent * 0.98);
                    sendProgress({
                        stage: "download",
                        percent: scaled,
                        message: `Téléchargement de v${check.latestVersion}… ${percent}%`
                    });
                }
            });

            if (isPortable) {
                sendProgress({ stage: "install", percent: 100, message: "Redémarrage pour appliquer la mise à jour…" });
                installPortableUpdate(destPath, ctx.portableExePath, process.pid);
                setTimeout(() => {
                    isQuitting = true;
                    app.quit();
                }, 400);
                return {
                    ok: true,
                    action: "restarting",
                    pluginUpdated,
                    path: ctx.portableExePath
                };
            }

            sendProgress({ stage: "done", percent: 100, message: `v${check.latestVersion} téléchargée dans Téléchargements.` });
            shell.showItemInFolder(destPath);
            return {
                ok: true,
                action: "downloaded",
                pluginUpdated,
                path: destPath
            };
        } catch (err) {
            return {
                ok: false,
                pluginUpdated,
                error: err && err.message ? err.message : "Échec de la mise à jour."
            };
        } finally {
            isUpdating = false;
        }
    });

    ipcMain.on("lan:send", (_, msg) => {
        if (lanServer) lanServer.sendFromPc(msg);
    });

    ipcMain.on("window:bring-to-front", () => {
        if (!mainWindow) return;
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
        mainWindow.flashFrame(true);
    });

    ipcMain.on("media:state", (_, state) => {
        if (localApi) localApi.updateMediaState(state);
    });

    ipcMain.on("peer:status", (_, status) => {
        if (localApi) localApi.setPeerConnected(Boolean(status && status.p2pConnected));
        if (tray) {
            const label = status && status.p2pConnected
                ? `StormLink PC — Connecté (${status.mode || "P2P"} • ${status.deviceName || "Android"})`
                : "StormLink PC — En attente";
            tray.setToolTip(label);
        }
    });
}

const gotSingleInstanceLock = (qaSmokeMode || Boolean(captureDir)) ? true : app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
    app.quit();
} else {
    app.on("second-instance", () => {
        showMainWindow();
    });

    app.whenReady().then(async () => {
        loadConfig();
        if (qaSmokeMode || captureDir) {
            config.localApiPort = 0;
            config.lanSignalPort = 0;
        }
        setupIpc();

        // Enable native Windows WASAPI loopback audio capture for PC -> Phone streaming
        try {
            session.defaultSession.setDisplayMediaRequestHandler(async (_req, callback) => {
                try {
                    const sources = await desktopCapturer.getSources({ types: ["screen"] });
                    if (sources.length > 0) {
                        callback({
                            video: sources[0],
                            audio: loopbackMuteLocal ? "loopbackWithMute" : "loopback"
                        });
                    } else {
                        callback({});
                    }
                } catch {
                    callback({});
                }
            });
        } catch (err) {
            console.error("[StormLink PC] Display media handler setup failed:", err.message);
        }

        localApi = new LocalDiscordApiServer({
            host: "127.0.0.1",
            port: config.localApiPort,
            onCommand: (cmd) => {
                if (mainWindow && !mainWindow.isDestroyed()) {
                    mainWindow.webContents.send("discord:command", cmd);
                }
            }
        });

        lanServer = new LanDiscoveryAndSignalServer({
            host: "0.0.0.0",
            port: config.lanSignalPort,
            deviceName: config.deviceName,
            secret: config.signalSecret,
            onSignalMessage: (msg) => {
                if (mainWindow && !mainWindow.isDestroyed()) {
                    mainWindow.webContents.send("lan:signal", msg);
                }
            }
        });

        try {
            await localApi.start();
        } catch (err) {
            console.error("[StormLink PC] Failed to start local API on port", config.localApiPort, err.message);
        }

        try {
            await lanServer.start();
        } catch (err) {
            console.error("[StormLink PC] Failed to start LAN server on port", config.lanSignalPort, err.message);
        }

        const appIcon = createTrayIcon();
        createWindow(appIcon);
        if (!qaSmokeMode && !captureDir) setupTray(appIcon);
    });
}

app.on("before-quit", async () => {
    isQuitting = true;
    if (lanServer) {
        await lanServer.stop();
        lanServer = null;
    }
    if (localApi) {
        await localApi.stop();
        localApi = null;
    }
});

app.on("window-all-closed", () => {
    if (isQuitting) app.quit();
});
