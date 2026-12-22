"use strict";

const { contextBridge, ipcRenderer } = require("electron");

// Strictly Electron-only imports so preload works with Electron 35 default sandbox: true.
contextBridge.exposeInMainWorld("stormLink", {
    getConfig: () => ipcRenderer.invoke("config:get"),
    saveConfig: (patch) => ipcRenderer.invoke("config:save", patch),
    copySecret: () => ipcRenderer.invoke("clipboard:copy-secret"),
    generatePairingQr: () => ipcRenderer.invoke("qr:generate"),
    setLoginItem: (enabled) => ipcRenderer.invoke("login-item:set", enabled),
    trustDevice: (device) => ipcRenderer.invoke("devices:trust", device),
    revokeDevice: (deviceId) => ipcRenderer.invoke("devices:revoke", deviceId),
    bringToFront: () => ipcRenderer.send("window:bring-to-front"),
    publishMediaState: (state) => ipcRenderer.send("media:state", state),
    publishPeerStatus: (status) => ipcRenderer.send("peer:status", status),
    setLoopbackMuteLocal: (mute) => ipcRenderer.invoke("capture:set-mute-local", Boolean(mute)),
    sendLanSignal: (msg) => ipcRenderer.send("lan:send", msg),
    getAppInfo: () => ipcRenderer.invoke("app:info"),
    checkForUpdates: () => ipcRenderer.invoke("updater:check"),
    installUpdate: (opts) => ipcRenderer.invoke("updater:install", opts || {}),
    openReleasePage: (url) => ipcRenderer.invoke("updater:open-release", url),
    onUpdateProgress: (callback) => {
        const listener = (_, payload) => callback(payload);
        ipcRenderer.on("updater:progress", listener);
        return () => ipcRenderer.removeListener("updater:progress", listener);
    },
    onTriggerUpdateCheck: (callback) => {
        const listener = () => callback();
        ipcRenderer.on("updater:trigger-check", listener);
        return () => ipcRenderer.removeListener("updater:trigger-check", listener);
    },
    onDiscordCommand: (callback) => {
        const listener = (_, cmd) => callback(cmd);
        ipcRenderer.on("discord:command", listener);
        return () => ipcRenderer.removeListener("discord:command", listener);
    },
    onLanSignal: (callback) => {
        const listener = (_, msg) => callback(msg);
        ipcRenderer.on("lan:signal", listener);
        return () => ipcRenderer.removeListener("lan:signal", listener);
    }
});
