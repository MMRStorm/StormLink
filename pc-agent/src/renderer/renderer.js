"use strict";

(() => {
    const api = window.stormLink;
    const adpcm = window.StormAdpcm || window.YtmAdpcm;

    let config = null;
    let signalWs = null;
    let reconnectTimer = null;
    let reconnectDelay = 1500;

    let currentSessionId = null;
    let currentSessionSource = null; // "remote" | "lan"
    let currentSessionMode = "audio_and_control";
    let currentPhoneName = "";
    let relayActive = false;
    let pendingApproval = null;
    let headsetPaused = false;
    let headsetName = "";

    // PC -> Phone capture state (WASAPI loopback via getDisplayMedia)
    let pcCaptureActive = false;
    let pcCaptureRequested = false;
    let pcCaptureMuteLocal = false;
    let activeAudioMode = "phone_to_pc"; // "phone_to_pc" | "pc_to_phone" | "shared"
    let pcCaptureStream = null;
    let pcCaptureCtx = null;
    let pcCaptureSource = null;
    let pcCaptureWorklet = null;
    let pcOpusEncoder = null;
    let pcOpusSeq = 0;
    let pcOpusTimestampUs = 0;
    let pcCapturePacketsSent = 0;
    let pcCaptureLastStatTs = 0;
    let pcAdpcmStateL = null;
    let pcAdpcmStateR = null;
    let pcAdpcmSeq = 0;

    let pc = null;
    let controlChannel = null;
    let audioChannel = null;

    let audioCtx = null;
    let workletNode = null;
    let gainNode = null;
    let opusDecoder = null;
    let opusTimestampUs = 0;
    let activeCodecLabel = "IMA-ADPCM";
    let packetsReceived = 0;
    let lastAudioStatsTs = 0;
    let workletBufferedMs = 0;
    let workletUnderruns = 0;

    const elBadgeRemote = document.getElementById("badge-remote");
    const elBadgeP2p = document.getElementById("badge-p2p");
    const elApprovalBanner = document.getElementById("approval-banner");
    const elApprovalInfo = document.getElementById("approval-info");
    const elApprovalCode = document.getElementById("approval-code");
    const elNpCover = document.getElementById("np-cover");
    const elNpFallback = document.getElementById("np-cover-fallback");
    const elNpTitle = document.getElementById("np-title");
    const elNpArtist = document.getElementById("np-artist");
    const elAudioStat = document.getElementById("np-audio-stat");
    const elPcMute = document.getElementById("btn-pc-mute");
    const elPcVolume = document.getElementById("pc-volume");
    const elPcVolumeLabel = document.getElementById("pc-volume-label");
    const elPcBuffer = document.getElementById("pc-buffer");
    const elPcBufferLabel = document.getElementById("pc-buffer-label");
    const elModePhoneToPc = document.getElementById("mode-phone-to-pc");
    const elModePcToPhone = document.getElementById("mode-pc-to-phone");
    const elModeShared = document.getElementById("mode-shared");
    const elModeHint = document.getElementById("mode-hint");
    const elPcCaptureStat = document.getElementById("pc-capture-stat");
    const elInputAllowPcStream = document.getElementById("input-allow-pc-stream");
    const elTrustedList = document.getElementById("trusted-list");

    const elInputUrl = document.getElementById("input-signal-url");
    const elInputSecret = document.getElementById("input-signal-secret");
    const elBtnCopySecret = document.getElementById("btn-copy-secret");
    const elBtnShowQr = document.getElementById("btn-show-qr");
    const elQrModal = document.getElementById("qr-modal");
    const elQrImage = document.getElementById("qr-image");
    const elQrSkeleton = document.getElementById("qr-skeleton");
    const elQrError = document.getElementById("qr-error");
    const elBtnRetryQr = document.getElementById("btn-retry-qr");
    const elBtnCloseQr = document.getElementById("btn-close-qr");
    const elToastHost = document.getElementById("ler-toast-host");
    const elUpdateBanner = document.getElementById("update-banner");
    const elUpdateBannerTitle = document.getElementById("update-banner-title");
    const elUpdateBannerNotes = document.getElementById("update-banner-notes");
    const elUpdateProgressWrap = document.getElementById("update-progress-wrap");
    const elUpdateProgressFill = document.getElementById("update-progress-fill");
    const elUpdateProgressLabel = document.getElementById("update-progress-label");
    const elUpdatePluginRow = document.getElementById("update-plugin-row");
    const elInputUpdateBdPlugin = document.getElementById("input-update-bd-plugin");
    const elBtnInstallUpdate = document.getElementById("btn-install-update");
    const elBtnOpenRelease = document.getElementById("btn-open-release");
    const elAppVersionLabel = document.getElementById("app-version-label");
    const elAppInstallMode = document.getElementById("app-install-mode");
    const elBtnCheckUpdates = document.getElementById("btn-check-updates");
    const elUpdateStatus = document.getElementById("update-status");
    const elInputOpenAtLogin = document.getElementById("input-open-at-login");
    const elInputTurnUrl = document.getElementById("input-turn-url");
    const elInputTurnUser = document.getElementById("input-turn-user");
    const elInputTurnPass = document.getElementById("input-turn-pass");

    let latestUpdateInfo = null;
    let isCheckingUpdate = false;
    let isInstallingUpdate = false;

    const INSTALL_MODE_LABELS = {
        portable: "Portable",
        git: "Git / Dev",
        source: "Source"
    };

    function formatUpdateActionLabel(installMode, version) {
        if (installMode === "portable") {
            return `Mettre à jour & Redémarrer (v${version})`;
        }
        return `Télécharger v${version} (portable)`;
    }

    async function runUpdateCheck({ silent = false } = {}) {
        if (!api || typeof api.checkForUpdates !== "function" || isCheckingUpdate || isInstallingUpdate) return;
        isCheckingUpdate = true;
        if (elBtnCheckUpdates) elBtnCheckUpdates.disabled = true;
        if (!silent && elUpdateStatus) {
            elUpdateStatus.textContent = "Vérification sur GitHub Releases…";
        }

        try {
            const res = await api.checkForUpdates();
            if (!res || !res.ok) {
                if (!silent && elUpdateStatus) {
                    elUpdateStatus.textContent = (res && res.error) || "Impossible de vérifier les mises à jour.";
                }
                if (!silent) showToast((res && res.error) || "Échec de la vérification.", "danger");
                return;
            }

            if (elAppInstallMode && res.installMode) {
                elAppInstallMode.textContent = INSTALL_MODE_LABELS[res.installMode] || "Source";
            }

            if (res.hasUpdate) {
                latestUpdateInfo = res;
                if (elUpdateBannerTitle) {
                    elUpdateBannerTitle.textContent = `StormLink PC v${res.latestVersion} est disponible`;
                }
                if (elUpdateBannerNotes) {
                    const notes = (res.releaseNotes || "").trim();
                    elUpdateBannerNotes.textContent = notes || "Nouvelle version disponible sur GitHub Releases.";
                }
                if (elBtnInstallUpdate) {
                    elBtnInstallUpdate.textContent = formatUpdateActionLabel(res.installMode, res.latestVersion);
                    elBtnInstallUpdate.disabled = false;
                }
                if (elUpdatePluginRow) {
                    const showPluginOpt = Boolean(res.betterDiscordPluginInstalled && res.pluginAsset);
                    elUpdatePluginRow.classList.toggle("hidden", !showPluginOpt);
                }
                if (elUpdateBanner) elUpdateBanner.classList.remove("hidden");
                if (elUpdateStatus) {
                    elUpdateStatus.textContent = `Mise à jour v${res.latestVersion} prête (actuelle : v${res.currentVersion}).`;
                }
                if (!silent) showToast(`Mise à jour v${res.latestVersion} disponible.`);
            } else {
                latestUpdateInfo = null;
                if (elUpdateBanner) elUpdateBanner.classList.add("hidden");
                if (elUpdateStatus) {
                    elUpdateStatus.textContent = `À jour (v${res.currentVersion}).`;
                }
                if (!silent) showToast(`Déjà sur la dernière version (v${res.currentVersion}).`);
            }
        } catch {
            if (!silent && elUpdateStatus) {
                elUpdateStatus.textContent = "Erreur lors de la vérification GitHub.";
            }
        } finally {
            isCheckingUpdate = false;
            if (elBtnCheckUpdates) elBtnCheckUpdates.disabled = false;
        }
    }

    async function runUpdateInstall() {
        if (!api || typeof api.installUpdate !== "function" || isInstallingUpdate || !latestUpdateInfo) return;
        isInstallingUpdate = true;
        if (elBtnInstallUpdate) elBtnInstallUpdate.disabled = true;
        if (elBtnCheckUpdates) elBtnCheckUpdates.disabled = true;
        if (elUpdateProgressWrap) elUpdateProgressWrap.classList.remove("hidden");
        if (elUpdateProgressFill) elUpdateProgressFill.style.width = "0%";
        if (elUpdateProgressLabel) elUpdateProgressLabel.textContent = "0%";
        if (elUpdateStatus) elUpdateStatus.textContent = "Préparation de la mise à jour…";

        try {
            const updatePlugin = Boolean(
                elUpdatePluginRow &&
                !elUpdatePluginRow.classList.contains("hidden") &&
                elInputUpdateBdPlugin &&
                elInputUpdateBdPlugin.checked
            );
            const res = await api.installUpdate({ updateDiscordPlugin: updatePlugin });
            if (!res || !res.ok) {
                const suffix = res && res.pluginUpdated ? " (plugin BetterDiscord mis à jour)" : "";
                const msg = ((res && res.error) || "Échec du téléchargement de la mise à jour.") + suffix;
                if (elUpdateStatus) elUpdateStatus.textContent = msg;
                if (elBtnInstallUpdate) elBtnInstallUpdate.textContent = "Réessayer";
                showToast(msg, "danger");
                return;
            }

            if (res.action === "restarting") {
                if (elUpdateStatus) elUpdateStatus.textContent = "Redémarrage pour appliquer la mise à jour…";
                showToast("Mise à jour vérifiée — redémarrage…");
                return;
            }

            if (res.action === "downloaded") {
                const suffix = res.pluginUpdated ? " (+ plugin BetterDiscord mis à jour)" : "";
                if (elUpdateStatus) elUpdateStatus.textContent = `Téléchargée dans Téléchargements${suffix}.`;
                showToast(`v${latestUpdateInfo.latestVersion} téléchargée${suffix}.`);
                if (elBtnInstallUpdate) {
                    elBtnInstallUpdate.textContent = formatUpdateActionLabel(latestUpdateInfo.installMode, latestUpdateInfo.latestVersion);
                }
                return;
            }

            if (res.action === "open_release" && res.releaseUrl) {
                await api.openReleasePage(res.releaseUrl);
                if (elUpdateStatus) elUpdateStatus.textContent = res.message || "Ouverture de GitHub Releases.";
            }
        } catch {
            if (elUpdateStatus) elUpdateStatus.textContent = "Erreur inattendue pendant la mise à jour.";
            showToast("Échec de la mise à jour.", "danger");
        } finally {
            isInstallingUpdate = false;
            if (elBtnInstallUpdate) elBtnInstallUpdate.disabled = false;
            if (elBtnCheckUpdates) elBtnCheckUpdates.disabled = false;
        }
    }

    function initLerCursorHalo(root = document) {
        if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
        if (window.matchMedia && window.matchMedia("(hover: none)").matches) return;
        root.addEventListener("pointermove", (e) => {
            const target = e.target;
            if (!target || typeof target.closest !== "function") return;
            const card = target.closest(".ler-card");
            if (!card) return;
            const rect = card.getBoundingClientRect();
            if (!rect.width || !rect.height) return;
            card.style.setProperty("--mx", `${((e.clientX - rect.left) / rect.width) * 100}%`);
            card.style.setProperty("--my", `${((e.clientY - rect.top) / rect.height) * 100}%`);
        });
    }

    function showToast(message, variant = "emerald") {
        if (!elToastHost || !message) return;
        const toast = document.createElement("div");
        toast.className = variant === "danger" ? "ler-toast is-danger" : "ler-toast";
        toast.textContent = message;
        elToastHost.appendChild(toast);
        setTimeout(() => {
            toast.remove();
        }, 2600);
    }

    function setBadge(el, text, state) {
        el.textContent = text;
        el.className = `ler-badge badge ${state}`;
    }

    function base64ToArrayBuffer(b64) {
        const binary = atob(b64);
        const len = binary.length;
        const bytes = new Uint8Array(len);
        for (let i = 0; i < len; i++) {
            bytes[i] = binary.charCodeAt(i);
        }
        return bytes.buffer;
    }

    function updateAudioGain() {
        const vol = config ? config.audioOutputVolume : 100;
        const muted = (config ? config.audioOutputMuted : false) || headsetPaused;
        elPcVolume.value = String(vol);
        elPcVolumeLabel.textContent = `${vol}%`;
        elPcMute.textContent = headsetPaused
            ? "Son PC : Auto-muet (casque)"
            : (config && config.audioOutputMuted ? "Son PC : Muet" : "Son PC : Actif");
        if (gainNode && audioCtx) {
            gainNode.gain.setTargetAtTime(muted ? 0 : vol / 100, audioCtx.currentTime, 0.015);
        }
    }

    function applyAudioBufferMs(ms) {
        const clamped = Math.max(60, Math.min(1000, Math.round(Number(ms) || 250)));
        if (elPcBuffer) elPcBuffer.value = String(clamped);
        if (elPcBufferLabel) elPcBufferLabel.textContent = `${clamped} ms`;
        if (workletNode) {
            workletNode.port.postMessage({ type: "config", targetBufferMs: clamped });
        }
        return clamped;
    }

    async function ensureAudioEngine() {
        if (audioCtx && workletNode) {
            if (audioCtx.state === "suspended") {
                await audioCtx.resume();
            }
            return;
        }
        audioCtx = new AudioContext({ sampleRate: 48000, latencyHint: "interactive" });
        await audioCtx.audioWorklet.addModule("./audio-worklet.js");
        workletNode = new AudioWorkletNode(audioCtx, "ytm-jitter-audio-processor", {
            numberOfInputs: 0,
            numberOfOutputs: 1,
            outputChannelCount: [2]
        });
        workletNode.port.onmessage = (event) => {
            const msg = event.data;
            if (msg && msg.type === "stats") {
                workletBufferedMs = Number(msg.bufferedMs) || 0;
                workletUnderruns = Number(msg.underruns) || 0;
            }
        };
        applyAudioBufferMs((config && config.audioBufferMs) ?? 250);
        gainNode = audioCtx.createGain();
        workletNode.connect(gainNode);
        gainNode.connect(audioCtx.destination);
        updateAudioGain();
        if (audioCtx.state === "suspended") {
            await audioCtx.resume();
        }
    }

    function ensureOpusDecoder() {
        if (opusDecoder && opusDecoder.state === "configured") return opusDecoder;
        if (typeof AudioDecoder !== "function" || typeof EncodedAudioChunk !== "function") return null;

        try {
            opusDecoder = new AudioDecoder({
                output: (audioData) => {
                    if (!workletNode) {
                        audioData.close();
                        return;
                    }
                    try {
                        const frames = audioData.numberOfFrames;
                        const channels = audioData.numberOfChannels;
                        const left = new Float32Array(frames);
                        const right = new Float32Array(frames);
                        audioData.copyTo(left, { planeIndex: 0, format: "f32-planar" });
                        if (channels >= 2) {
                            audioData.copyTo(right, { planeIndex: 1, format: "f32-planar" });
                        } else {
                            right.set(left);
                        }
                        workletNode.port.postMessage(
                            { type: "pcm", left, right },
                            [left.buffer, right.buffer]
                        );
                    } catch {
                        // Fallback ignore malformed frame
                    } finally {
                        audioData.close();
                    }
                },
                error: () => {
                    try { opusDecoder.close(); } catch { /* ignore */ }
                    opusDecoder = null;
                }
            });
            opusDecoder.configure({
                codec: "opus",
                sampleRate: 48000,
                numberOfChannels: 2
            });
            opusTimestampUs = 0;
            return opusDecoder;
        } catch {
            opusDecoder = null;
            return null;
        }
    }

    function resetAudioEngine() {
        packetsReceived = 0;
        workletBufferedMs = 0;
        workletUnderruns = 0;
        headsetPaused = false;
        headsetName = "";
        if (opusDecoder) {
            try { opusDecoder.close(); } catch { /* ignore */ }
            opusDecoder = null;
        }
        opusTimestampUs = 0;
        if (workletNode) {
            workletNode.port.postMessage({ type: "reset" });
        }
        updateAudioGain();
        elAudioStat.textContent = "Audio : inactif";
    }

    function handleIncomingAudioBuffer(arrayBuffer, modeLabel) {
        if (headsetPaused || activeAudioMode !== "phone_to_pc") return;
        const header = adpcm.parseAudioPacketHeader(arrayBuffer);
        if (!header) return;

        if (!workletNode) {
            ensureAudioEngine().catch(() => {});
            return;
        }

        if (header.codec === adpcm.CODEC_OPUS) {
            const decoder = ensureOpusDecoder();
            if (!decoder) return;
            const opusBytes = new Uint8Array(arrayBuffer, header.payloadOffset);
            if (opusBytes.byteLength === 0) return;
            try {
                decoder.decode(new EncodedAudioChunk({
                    type: "key",
                    timestamp: opusTimestampUs,
                    duration: 20000,
                    data: opusBytes
                }));
                opusTimestampUs += 20000;
                activeCodecLabel = "Opus 128 kbps";
            } catch {
                return;
            }
        } else {
            const decoded = adpcm.decodeStereoPacket(arrayBuffer);
            if (!decoded) return;
            workletNode.port.postMessage(
                { type: "pcm", left: decoded.left, right: decoded.right },
                [decoded.left.buffer, decoded.right.buffer]
            );
            activeCodecLabel = "IMA-ADPCM";
        }

        packetsReceived += 1;
        const now = Date.now();
        if (now - lastAudioStatsTs > 1000) {
            lastAudioStatsTs = now;
            const targetMs = (config && config.audioBufferMs) ?? 250;
            elAudioStat.textContent = `Audio ${modeLabel} • ${activeCodecLabel} • Tampon ${workletBufferedMs}/${targetMs} ms • ${workletUnderruns} coupure(s)`;
        }
    }

    function arrayBufferToBase64(buffer) {
        const bytes = new Uint8Array(buffer);
        let binary = "";
        for (let i = 0; i < bytes.byteLength; i++) {
            binary += String.fromCharCode(bytes[i]);
        }
        return btoa(binary);
    }

    function sendOutgoingAudioPacket(packetBytes) {
        if (audioChannel && audioChannel.readyState === "open") {
            if (audioChannel.bufferedAmount < 131072) {
                audioChannel.send(packetBytes.buffer.slice(packetBytes.byteOffset, packetBytes.byteOffset + packetBytes.byteLength));
            }
            return true;
        }
        if (relayActive && currentSessionId && currentSessionSource) {
            sendSignalTo(currentSessionSource, {
                type: "relay_audio",
                sessionId: currentSessionId,
                payload: arrayBufferToBase64(packetBytes)
            });
            return true;
        }
        return false;
    }

    function wrapOpusPacket(opusBytes, samplesPerChannel) {
        const out = new Uint8Array(20 + opusBytes.byteLength);
        const view = new DataView(out.buffer);
        view.setUint32(0, (pcOpusSeq++) >>> 0, false);
        view.setUint32(4, 48000, false);
        view.setUint16(8, samplesPerChannel, false);
        view.setUint8(10, 2);
        view.setUint8(11, adpcm.CODEC_OPUS);
        out.set(opusBytes, 20);
        return out;
    }

    function ensurePcOpusEncoder() {
        if (pcOpusEncoder && pcOpusEncoder.state === "configured") return pcOpusEncoder;
        if (typeof AudioEncoder !== "function" || typeof AudioData !== "function") return null;
        try {
            pcOpusEncoder = new AudioEncoder({
                output: (chunk) => {
                    if (!pcCaptureActive) return;
                    const opusBytes = new Uint8Array(chunk.byteLength);
                    chunk.copyTo(opusBytes);
                    const pkt = wrapOpusPacket(opusBytes, 960);
                    if (sendOutgoingAudioPacket(pkt)) {
                        pcCapturePacketsSent += 1;
                        const now = Date.now();
                        if (now - pcCaptureLastStatTs > 1000 && elPcCaptureStat) {
                            pcCaptureLastStatTs = now;
                            elPcCaptureStat.textContent = `Opus 128k • ${pcCapturePacketsSent} trames`;
                        }
                    }
                },
                error: () => {
                    try { pcOpusEncoder.close(); } catch { /* ignore */ }
                    pcOpusEncoder = null;
                }
            });
            pcOpusEncoder.configure({
                codec: "opus",
                sampleRate: 48000,
                numberOfChannels: 2,
                bitrate: 128000
            });
            pcOpusSeq = 0;
            pcOpusTimestampUs = 0;
            return pcOpusEncoder;
        } catch {
            pcOpusEncoder = null;
            return null;
        }
    }

    function encodeAndSendPcCaptureFrame(left, right) {
        if (!pcCaptureActive) return;
        const frames = Math.min(left.length, right.length);
        const enc = ensurePcOpusEncoder();
        if (enc) {
            try {
                const planar = new Float32Array(frames * 2);
                planar.set(left.subarray(0, frames), 0);
                planar.set(right.subarray(0, frames), frames);
                const audioData = new AudioData({
                    format: "f32-planar",
                    sampleRate: 48000,
                    numberOfFrames: frames,
                    numberOfChannels: 2,
                    timestamp: pcOpusTimestampUs,
                    data: planar
                });
                pcOpusTimestampUs += Math.round((frames * 1_000_000) / 48000);
                enc.encode(audioData);
                audioData.close();
                return;
            } catch {
                try { enc.close(); } catch { /* ignore */ }
                pcOpusEncoder = null;
            }
        }

        // Fallback: stereo IMA-ADPCM
        const pcm = new Int16Array(frames * 2);
        for (let i = 0; i < frames; i++) {
            const sL = Math.max(-1, Math.min(1, left[i]));
            const sR = Math.max(-1, Math.min(1, right[i]));
            pcm[i * 2] = Math.round(sL * 32767);
            pcm[i * 2 + 1] = Math.round(sR * 32767);
        }
        if (!pcAdpcmStateL || !pcAdpcmStateR) {
            pcAdpcmStateL = { predictor: pcm[0] || 0, index: 16 };
            pcAdpcmStateR = { predictor: pcm[1] || 0, index: 16 };
            pcAdpcmSeq = 0;
        }
        const pkt = adpcm.encodeStereoPacket(pcm, pcAdpcmSeq++, 48000, pcAdpcmStateL, pcAdpcmStateR);
        if (sendOutgoingAudioPacket(pkt)) {
            pcCapturePacketsSent += 1;
            const now = Date.now();
            if (now - pcCaptureLastStatTs > 1000 && elPcCaptureStat) {
                pcCaptureLastStatTs = now;
                elPcCaptureStat.textContent = `ADPCM • ${pcCapturePacketsSent} trames`;
            }
        }
    }

    const MODE_HINTS = {
        phone_to_pc: "Écoute le son du téléphone sur ton PC (+ contrôles Discord)",
        pc_to_phone: "Envoie le son du PC vers le téléphone uniquement (PC en muet)",
        shared: "Même son sur le PC et le téléphone en même temps (écoute à 2)"
    };

    function sendModeSwitchToPhone(modeForPhone) {
        const payload = { type: "switch_mode", mode: modeForPhone };
        if (controlChannel && controlChannel.readyState === "open") {
            controlChannel.send(JSON.stringify(payload));
        } else if (relayActive && currentSessionId && currentSessionSource) {
            sendSignalTo(currentSessionSource, {
                type: "relay_control",
                sessionId: currentSessionId,
                payload
            });
        }
    }

    function updateModeSwitcherUi() {
        if (elModePhoneToPc) elModePhoneToPc.classList.toggle("active", activeAudioMode === "phone_to_pc");
        if (elModePcToPhone) elModePcToPhone.classList.toggle("active", activeAudioMode === "pc_to_phone");
        if (elModeShared) elModeShared.classList.toggle("active", activeAudioMode === "shared");
        if (elModeHint) elModeHint.textContent = MODE_HINTS[activeAudioMode] || MODE_HINTS.phone_to_pc;
        if (!pcCaptureActive && elPcCaptureStat) {
            elPcCaptureStat.textContent = "";
        }
    }

    function updatePcStreamButtonUi() {
        updateModeSwitcherUi();
    }

    async function setAudioMode(mode, { notifyPhone = true } = {}) {
        const nextMode = (mode === "pc_to_phone" || mode === "shared") ? mode : "phone_to_pc";
        activeAudioMode = nextMode;
        updateModeSwitcherUi();

        if (nextMode === "phone_to_pc") {
            stopPcToPhoneCapture();
            if (notifyPhone) sendModeSwitchToPhone("phone_to_pc");
            return;
        }

        const wantMuteLocal = nextMode === "pc_to_phone";
        const muteChanged = pcCaptureActive && pcCaptureMuteLocal !== wantMuteLocal;
        pcCaptureMuteLocal = wantMuteLocal;
        if (api && typeof api.setLoopbackMuteLocal === "function") {
            await api.setLoopbackMuteLocal(wantMuteLocal);
        }
        if (notifyPhone) sendModeSwitchToPhone("pc_to_phone");
        if (muteChanged) {
            stopPcToPhoneCapture();
        }
        pcCaptureRequested = true;
        if (currentSessionId) {
            startPcToPhoneCapture();
        }
    }

    function stopPcToPhoneCapture() {
        pcCaptureActive = false;
        pcCaptureRequested = false;
        pcCapturePacketsSent = 0;
        pcAdpcmStateL = null;
        pcAdpcmStateR = null;
        if (pcOpusEncoder) {
            try { pcOpusEncoder.close(); } catch { /* ignore */ }
            pcOpusEncoder = null;
        }
        if (pcCaptureWorklet) {
            try { pcCaptureWorklet.disconnect(); } catch { /* ignore */ }
            pcCaptureWorklet = null;
        }
        if (pcCaptureSource) {
            try { pcCaptureSource.disconnect(); } catch { /* ignore */ }
            pcCaptureSource = null;
        }
        if (pcCaptureStream) {
            for (const t of pcCaptureStream.getTracks()) {
                try { t.stop(); } catch { /* ignore */ }
            }
            pcCaptureStream = null;
        }
        if (pcCaptureCtx) {
            try { pcCaptureCtx.close(); } catch { /* ignore */ }
            pcCaptureCtx = null;
        }
        updatePcStreamButtonUi();
    }

    async function startPcToPhoneCapture() {
        if (pcCaptureActive) return;
        if (config && config.allowPcAudioStream === false) {
            if (elPcCaptureStat) elPcCaptureStat.textContent = "Bloqué par la config";
            return;
        }
        try {
            const stream = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true });
            // Immediately stop video track so only WASAPI loopback audio stays active
            for (const vt of stream.getVideoTracks()) {
                vt.stop();
                stream.removeTrack(vt);
            }
            if (stream.getAudioTracks().length === 0) {
                if (elPcCaptureStat) elPcCaptureStat.textContent = "Piste audio introuvable";
                return;
            }
            pcCaptureStream = stream;
            pcCaptureCtx = new AudioContext({ sampleRate: 48000, latencyHint: "interactive" });
            await pcCaptureCtx.audioWorklet.addModule("./pc-capture-worklet.js");
            pcCaptureSource = pcCaptureCtx.createMediaStreamSource(stream);
            pcCaptureWorklet = new AudioWorkletNode(pcCaptureCtx, "storm-pc-capture-processor", {
                numberOfInputs: 1,
                numberOfOutputs: 0
            });
            pcCaptureWorklet.port.onmessage = (ev) => {
                const msg = ev.data;
                if (msg && msg.type === "capture" && msg.left && msg.right) {
                    encodeAndSendPcCaptureFrame(msg.left, msg.right);
                }
            };
            pcCaptureSource.connect(pcCaptureWorklet);
            if (pcCaptureCtx.state === "suspended") await pcCaptureCtx.resume();
            pcCapturePacketsSent = 0;
            pcCaptureActive = true;
            updatePcStreamButtonUi();
            if (elPcCaptureStat) elPcCaptureStat.textContent = "Envoi audio PC → Tel…";
        } catch (err) {
            stopPcToPhoneCapture();
            if (elPcCaptureStat) elPcCaptureStat.textContent = "Erreur capture PC";
        }
    }

    function handleControlPayload(data) {
        if (!data || typeof data !== "object") return;
        if (data.type === "media_state") {
            api.publishMediaState(data);
            updateNowPlayingUi(data);
        } else if (data.type === "audio_route") {
            headsetPaused = Boolean(data.headsetConnected);
            headsetName = data.deviceName || "Casque";
            updateAudioGain();
            if (headsetPaused) {
                if (workletNode) workletNode.port.postMessage({ type: "reset" });
                elAudioStat.textContent = `Audio en pause : ${headsetName} branché sur le téléphone`;
            } else {
                elAudioStat.textContent = "Audio PC repris";
            }
        } else if (data.type === "pc_audio_request") {
            if (data.enabled) {
                const targetMode = activeAudioMode === "pc_to_phone" ? "pc_to_phone" : "shared";
                setAudioMode(targetMode, { notifyPhone: false });
            } else {
                setAudioMode("phone_to_pc", { notifyPhone: false });
            }
        }
    }

    function renderTrustedDevices() {
        elTrustedList.innerHTML = "";
        const list = (config && config.trustedDevices) || [];
        if (list.length === 0) {
            const li = document.createElement("li");
            li.className = "ler-well ler-empty-state";
            const iconWrap = document.createElement("span");
            iconWrap.className = "ler-empty-icon";
            iconWrap.setAttribute("aria-hidden", "true");
            iconWrap.innerHTML = `<svg class="ler-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>`;
            const text = document.createElement("span");
            text.textContent = "Aucun appareil mémorisé (approbation demandée à chaque connexion).";
            li.appendChild(iconWrap);
            li.appendChild(text);
            elTrustedList.appendChild(li);
            return;
        }
        for (const dev of list) {
            const li = document.createElement("li");
            li.className = "ler-well trusted-item";
            const span = document.createElement("span");
            span.className = "trusted-item-label";
            span.textContent = `${dev.deviceName} (${dev.deviceId.slice(0, 8)}…)`;
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "ler-btn ler-btn-danger ler-btn-sm";
            btn.textContent = "Révoquer";
            btn.addEventListener("click", async () => {
                config.trustedDevices = await api.revokeDevice(dev.deviceId);
                renderTrustedDevices();
                showToast(`Appareil révoqué : ${dev.deviceName}`);
            });
            li.appendChild(span);
            li.appendChild(btn);
            elTrustedList.appendChild(li);
        }
    }

    function updateNowPlayingUi(state) {
        if (!state || !state.song || !state.song.title) {
            elNpTitle.textContent = currentSessionId ? "Connecté (aucun morceau)" : "Aucun flux actif";
            elNpArtist.textContent = currentSessionId ? currentPhoneName : "En attente d'une connexion depuis ton téléphone…";
            elNpCover.classList.add("hidden");
            elNpFallback.classList.remove("hidden");
            return;
        }
        elNpTitle.textContent = state.song.title;
        elNpArtist.textContent = state.song.artist || "Artiste inconnu";
        if (state.coverBase64) {
            const prefix = state.coverBase64.startsWith("data:") ? "" : `data:${state.coverMime || "image/jpeg"};base64,`;
            elNpCover.src = prefix + state.coverBase64;
            elNpCover.classList.remove("hidden");
            elNpFallback.classList.add("hidden");
        } else if (state.clearCover) {
            elNpCover.classList.add("hidden");
            elNpFallback.classList.remove("hidden");
        }
    }

    function sendSignalTo(source, msg) {
        if (source === "lan") {
            api.sendLanSignal(msg);
            return;
        }
        if (signalWs && signalWs.readyState === WebSocket.OPEN) {
            signalWs.send(JSON.stringify(msg));
        }
    }

    function closePeerConnection(notifySignal = false) {
        if (notifySignal && currentSessionId && currentSessionSource) {
            sendSignalTo(currentSessionSource, { type: "session_end", sessionId: currentSessionId });
        }
        stopPcToPhoneCapture();
        activeAudioMode = "phone_to_pc";
        updateModeSwitcherUi();
        currentSessionId = null;
        currentSessionSource = null;
        currentSessionMode = "audio_and_control";
        currentPhoneName = "";
        relayActive = false;
        if (controlChannel) {
            try { controlChannel.close(); } catch { /* ignore */ }
            controlChannel = null;
        }
        if (audioChannel) {
            try { audioChannel.close(); } catch { /* ignore */ }
            audioChannel = null;
        }
        if (pc) {
            try { pc.close(); } catch { /* ignore */ }
            pc = null;
        }
        resetAudioEngine();
        setBadge(elBadgeP2p, "Flux : Inactif", "offline");
        api.publishPeerStatus({ p2pConnected: false });
        updateNowPlayingUi(null);
    }

    function buildIceServers() {
        const servers = (config.stunUrls || ["stun:stun.l.google.com:19302"]).map((url) => ({ urls: url }));
        if (config.turnUrl) {
            const turn = { urls: config.turnUrl };
            if (config.turnUsername) turn.username = config.turnUsername;
            if (config.turnCredential) turn.credential = config.turnCredential;
            servers.push(turn);
        }
        return servers;
    }

    function createPeerConnection(source, sessionId, deviceName, mode) {
        closePeerConnection(false);
        currentSessionId = sessionId;
        currentSessionSource = source;
        currentSessionMode = mode || "audio_and_control";
        currentPhoneName = deviceName || "Android";
        relayActive = false;
        setBadge(elBadgeP2p, source === "lan" ? "LAN : Négociation…" : "P2P : Négociation…", "pending");

        pc = new RTCPeerConnection({ iceServers: buildIceServers() });

        pc.onicecandidate = (event) => {
            if (event.candidate && currentSessionId && currentSessionSource === source) {
                sendSignalTo(source, {
                    type: "webrtc_ice",
                    sessionId: currentSessionId,
                    payload: {
                        candidate: event.candidate.candidate,
                        sdpMid: event.candidate.sdpMid,
                        sdpMLineIndex: event.candidate.sdpMLineIndex
                    }
                });
            }
        };

        pc.onconnectionstatechange = () => {
            if (!pc) return;
            const st = pc.connectionState;
            if (st === "connected") {
                relayActive = false;
                const modeLabel = source === "lan" ? "P2P Direct (LAN)" : "P2P Direct (5G)";
                setBadge(elBadgeP2p, `${modeLabel} • ${currentPhoneName}`, "online");
                api.publishPeerStatus({ p2pConnected: true, deviceName: currentPhoneName, mode: modeLabel });
            } else if ((st === "failed" || st === "disconnected") && relayActive) {
                return;
            } else if (st === "failed" || st === "closed") {
                if (!relayActive) closePeerConnection(false);
            }
        };

        pc.ondatachannel = (event) => {
            const ch = event.channel;
            if (ch.label === "control") {
                controlChannel = ch;
                ch.onmessage = (msgEv) => {
                    if (typeof msgEv.data !== "string") return;
                    try {
                        handleControlPayload(JSON.parse(msgEv.data));
                    } catch {
                        // Ignore malformed JSON
                    }
                };
            } else if (ch.label === "audio") {
                audioChannel = ch;
                ch.binaryType = "arraybuffer";
                ch.onopen = () => {
                    ensureAudioEngine().catch(() => {});
                    elAudioStat.textContent = "Audio P2P : prêt";
                    if (currentSessionMode === "pc_to_phone" || pcCaptureRequested) {
                        const targetMode = activeAudioMode === "pc_to_phone" ? "pc_to_phone" : "shared";
                        setAudioMode(targetMode, { notifyPhone: false });
                    }
                };
                ch.onmessage = (msgEv) => {
                    if (!(msgEv.data instanceof ArrayBuffer)) return;
                    handleIncomingAudioBuffer(msgEv.data, source === "lan" ? "P2P LAN" : "P2P Direct");
                };
                ch.onclose = () => {
                    if (!relayActive) resetAudioEngine();
                };
            }
        };
    }

    function showApprovalPrompt(source, req) {
        pendingApproval = { source, req };
        const modeLabel = req.mode === "control_only"
            ? "Contrôles seuls"
            : (req.mode === "pc_to_phone" ? "PC → Téléphone / Partagé à 2" : "Téléphone → PC (Audio + Contrôles)");
        elApprovalInfo.textContent = `${req.deviceName} (${req.remoteIp}) demande une connexion [${modeLabel}].`;
        elApprovalCode.textContent = req.verifyCode;
        elApprovalBanner.classList.remove("hidden");
        api.bringToFront();
    }

    function hideApprovalPrompt() {
        pendingApproval = null;
        elApprovalBanner.classList.add("hidden");
    }

    async function handleApprovalDecision(approved, rememberDevice) {
        if (!pendingApproval) return;
        const { source, req } = pendingApproval;
        hideApprovalPrompt();

        if (approved && rememberDevice) {
            config.trustedDevices = await api.trustDevice({
                deviceId: req.deviceId,
                deviceName: req.deviceName
            });
            renderTrustedDevices();
        }

        sendSignalTo(source, {
            type: "connect_decision",
            requestId: req.requestId,
            approved,
            reason: approved ? undefined : "rejected_by_user"
        });
    }

    async function handleSignalMessage(source, msg) {
        switch (msg.type) {
            case "registered":
                if (source === "remote") {
                    setBadge(elBadgeRemote, "Serveur distant : Connecté", "online");
                    reconnectDelay = 1500;
                }
                break;

            case "connect_request": {
                const isTrusted = (config.trustedDevices || []).some((d) => d.deviceId === msg.deviceId);
                if (isTrusted) {
                    sendSignalTo(source, { type: "connect_decision", requestId: msg.requestId, approved: true });
                } else {
                    showApprovalPrompt(source, msg);
                }
                break;
            }

            case "connect_cancelled":
                if (pendingApproval && pendingApproval.req.requestId === msg.requestId) {
                    hideApprovalPrompt();
                }
                break;

            case "session_ready":
                createPeerConnection(source, msg.sessionId, msg.deviceName, msg.mode);
                break;

            case "webrtc_offer":
                if (!pc || msg.sessionId !== currentSessionId) return;
                await pc.setRemoteDescription(new RTCSessionDescription(msg.payload));
                const answer = await pc.createAnswer();
                await pc.setLocalDescription(answer);
                sendSignalTo(source, {
                    type: "webrtc_answer",
                    sessionId: currentSessionId,
                    payload: { type: answer.type, sdp: answer.sdp }
                });
                break;

            case "webrtc_ice":
                if (!pc || msg.sessionId !== currentSessionId || !msg.payload) return;
                try {
                    await pc.addIceCandidate(new RTCIceCandidate(msg.payload));
                } catch {
                    // Ignore late/invalid candidates
                }
                break;

            case "relay_control":
                if (msg.sessionId !== currentSessionId || !msg.payload) return;
                if (!relayActive) {
                    relayActive = true;
                    const modeLabel = source === "lan" ? "Relais LAN" : "Relais distant (CGNAT)";
                    setBadge(elBadgeP2p, `${modeLabel} • ${currentPhoneName}`, "online");
                    api.publishPeerStatus({ p2pConnected: true, deviceName: currentPhoneName, mode: modeLabel });
                }
                handleControlPayload(msg.payload);
                break;

            case "relay_audio":
                if (msg.sessionId !== currentSessionId || typeof msg.payload !== "string") return;
                if (!relayActive) {
                    relayActive = true;
                    const modeLabel = source === "lan" ? "Relais LAN" : "Relais distant (CGNAT)";
                    setBadge(elBadgeP2p, `${modeLabel} • ${currentPhoneName}`, "online");
                    api.publishPeerStatus({ p2pConnected: true, deviceName: currentPhoneName, mode: modeLabel });
                    ensureAudioEngine().catch(() => {});
                }
                try {
                    const buf = base64ToArrayBuffer(msg.payload);
                    handleIncomingAudioBuffer(buf, source === "lan" ? "Relais LAN" : "Relais distant");
                } catch {
                    // Ignore malformed audio frame
                }
                break;

            case "session_ended":
                if (msg.sessionId === currentSessionId) {
                    closePeerConnection(false);
                }
                break;

            default:
                break;
        }
    }

    function connectSignal() {
        if (reconnectTimer) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
        }
        if (signalWs) {
            try { signalWs.close(); } catch { /* ignore */ }
            signalWs = null;
        }
        if (!config || !config.signalUrl || !config.signalSecret) {
            setBadge(elBadgeRemote, "Serveur distant : Optionnel", "offline");
            return;
        }

        let wsUrl;
        try {
            const u = new URL(config.signalUrl);
            u.searchParams.set("token", config.signalSecret);
            wsUrl = u.toString();
        } catch {
            setBadge(elBadgeRemote, "Serveur distant : URL invalide", "offline");
            return;
        }

        setBadge(elBadgeRemote, "Serveur distant : Connexion…", "pending");
        const ws = new WebSocket(wsUrl);
        signalWs = ws;

        ws.onopen = () => {
            if (signalWs !== ws) return;
            ws.send(JSON.stringify({
                type: "register",
                role: "pc",
                deviceId: config.deviceId,
                deviceName: config.deviceName
            }));
        };

        ws.onmessage = (ev) => {
            if (signalWs !== ws || typeof ev.data !== "string") return;
            try {
                handleSignalMessage("remote", JSON.parse(ev.data));
            } catch {
                // Ignore invalid JSON
            }
        };

        ws.onclose = () => {
            if (signalWs !== ws) return;
            signalWs = null;
            setBadge(elBadgeRemote, "Serveur distant : Hors-ligne", "offline");
            reconnectTimer = setTimeout(() => {
                reconnectDelay = Math.min(reconnectDelay * 1.5, 15000);
                connectSignal();
            }, reconnectDelay);
        };
    }

    api.onLanSignal((msg) => {
        if (msg && typeof msg === "object") {
            handleSignalMessage("lan", msg);
        }
    });

    api.onDiscordCommand((cmd) => {
        const payload = { type: "command", ...cmd };
        if (controlChannel && controlChannel.readyState === "open") {
            controlChannel.send(JSON.stringify(payload));
        } else if (relayActive && currentSessionId && currentSessionSource) {
            sendSignalTo(currentSessionSource, {
                type: "relay_control",
                sessionId: currentSessionId,
                payload
            });
        }
    });

    document.getElementById("btn-approve-once").addEventListener("click", () => handleApprovalDecision(true, false));
    document.getElementById("btn-approve-trust").addEventListener("click", () => handleApprovalDecision(true, true));
    document.getElementById("btn-deny").addEventListener("click", () => handleApprovalDecision(false, false));
    document.getElementById("btn-disconnect-p2p").addEventListener("click", () => {
        closePeerConnection(true);
        showToast("Session audio fermée.");
    });

    elBtnCopySecret.addEventListener("click", async () => {
        const ok = await api.copySecret();
        const prev = elBtnCopySecret.textContent;
        elBtnCopySecret.textContent = ok ? "Copié !" : "Vide";
        showToast(ok ? "Clé d'appairage copiée." : "Aucune clé à copier.", ok ? "emerald" : "danger");
        setTimeout(() => { elBtnCopySecret.textContent = prev; }, 1200);
    });

    async function openQrModal() {
        const qrFrame = elQrImage.closest(".qr-frame");
        elQrModal.classList.remove("hidden");
        elQrError.classList.add("hidden");
        if (elBtnRetryQr) elBtnRetryQr.classList.add("hidden");
        if (qrFrame) qrFrame.classList.add("hidden");
        if (elQrSkeleton) elQrSkeleton.classList.remove("hidden");

        try {
            const res = await api.generatePairingQr();
            if (elQrSkeleton) elQrSkeleton.classList.add("hidden");
            if (res && res.ok && res.dataUrl) {
                elQrImage.src = res.dataUrl;
                elQrImage.classList.remove("hidden");
                if (qrFrame) qrFrame.classList.remove("hidden");
            } else {
                elQrImage.classList.add("hidden");
                elQrError.textContent = (res && res.error) || "Impossible de générer le QR Code.";
                elQrError.classList.remove("hidden");
                if (elBtnRetryQr) elBtnRetryQr.classList.remove("hidden");
            }
        } catch {
            if (elQrSkeleton) elQrSkeleton.classList.add("hidden");
            elQrImage.classList.add("hidden");
            elQrError.textContent = "Erreur inattendue lors de la génération du QR Code.";
            elQrError.classList.remove("hidden");
            if (elBtnRetryQr) elBtnRetryQr.classList.remove("hidden");
        }
    }

    elBtnShowQr.addEventListener("click", openQrModal);
    if (elBtnRetryQr) elBtnRetryQr.addEventListener("click", openQrModal);

    elBtnCloseQr.addEventListener("click", () => elQrModal.classList.add("hidden"));
    elQrModal.addEventListener("click", (ev) => {
        if (ev.target === elQrModal) elQrModal.classList.add("hidden");
    });
    document.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape" && !elQrModal.classList.contains("hidden")) {
            elQrModal.classList.add("hidden");
        }
    });

    if (elModePhoneToPc) {
        elModePhoneToPc.addEventListener("click", () => setAudioMode("phone_to_pc"));
    }
    if (elModePcToPhone) {
        elModePcToPhone.addEventListener("click", () => setAudioMode("pc_to_phone"));
    }
    if (elModeShared) {
        elModeShared.addEventListener("click", () => setAudioMode("shared"));
    }

    if (elInputAllowPcStream) {
        elInputAllowPcStream.addEventListener("change", async () => {
            config.allowPcAudioStream = elInputAllowPcStream.checked;
            if (!config.allowPcAudioStream && pcCaptureActive) {
                setAudioMode("phone_to_pc");
            }
            await api.saveConfig({ allowPcAudioStream: config.allowPcAudioStream });
        });
    }

    elInputOpenAtLogin.addEventListener("change", async () => {
        config.openAtLogin = await api.setLoginItem(elInputOpenAtLogin.checked);
    });

    elPcVolume.addEventListener("input", async () => {
        config.audioOutputVolume = Number(elPcVolume.value);
        config.audioOutputMuted = config.audioOutputVolume === 0;
        updateAudioGain();
        await api.saveConfig({
            audioOutputVolume: config.audioOutputVolume,
            audioOutputMuted: config.audioOutputMuted
        });
    });

    elPcMute.addEventListener("click", async () => {
        config.audioOutputMuted = !config.audioOutputMuted;
        updateAudioGain();
        await api.saveConfig({ audioOutputMuted: config.audioOutputMuted });
    });

    if (elPcBuffer) {
        elPcBuffer.addEventListener("input", () => {
            const val = applyAudioBufferMs(elPcBuffer.value);
            if (config) config.audioBufferMs = val;
        });
        elPcBuffer.addEventListener("change", async () => {
            const val = applyAudioBufferMs(elPcBuffer.value);
            if (config) config.audioBufferMs = val;
            await api.saveConfig({ audioBufferMs: val });
        });
    }

    document.getElementById("config-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        config = await api.saveConfig({
            signalUrl: elInputUrl.value,
            signalSecret: elInputSecret.value,
            turnUrl: elInputTurnUrl.value,
            turnUsername: elInputTurnUser.value,
            turnCredential: elInputTurnPass.value,
            allowPcAudioStream: elInputAllowPcStream ? elInputAllowPcStream.checked : true,
            openAtLogin: elInputOpenAtLogin.checked
        });
        reconnectDelay = 1500;
        connectSignal();
        showToast("Configuration enregistrée.");
    });

    if (elBtnCheckUpdates) {
        elBtnCheckUpdates.addEventListener("click", () => runUpdateCheck({ silent: false }));
    }
    if (elBtnInstallUpdate) {
        elBtnInstallUpdate.addEventListener("click", runUpdateInstall);
    }
    if (elBtnOpenRelease) {
        elBtnOpenRelease.addEventListener("click", () => {
            if (api && typeof api.openReleasePage === "function") {
                api.openReleasePage(latestUpdateInfo ? latestUpdateInfo.releaseUrl : "");
            }
        });
    }
    if (api && typeof api.onUpdateProgress === "function") {
        api.onUpdateProgress((payload) => {
            if (!payload || typeof payload !== "object") return;
            const pct = Math.max(0, Math.min(100, Number(payload.percent) || 0));
            if (elUpdateProgressWrap) elUpdateProgressWrap.classList.remove("hidden");
            if (elUpdateProgressFill) elUpdateProgressFill.style.width = `${pct}%`;
            if (elUpdateProgressLabel) elUpdateProgressLabel.textContent = `${pct}%`;
            if (payload.message && elUpdateStatus) {
                elUpdateStatus.textContent = payload.message;
            }
        });
    }
    if (api && typeof api.onTriggerUpdateCheck === "function") {
        api.onTriggerUpdateCheck(() => runUpdateCheck({ silent: false }));
    }

    initLerCursorHalo(document);

    (async () => {
        config = await api.getConfig();
        if (api && typeof api.getAppInfo === "function") {
            const info = await api.getAppInfo();
            if (elAppVersionLabel && info && info.version) {
                elAppVersionLabel.textContent = `StormLink PC v${info.version}`;
            }
            if (elAppInstallMode && info && info.installMode) {
                elAppInstallMode.textContent = INSTALL_MODE_LABELS[info.installMode] || "Source";
            }
            if (info && !info.disableAutoUpdateCheck) {
                setTimeout(() => runUpdateCheck({ silent: true }), 2500);
            }
        }
        elInputUrl.value = config.signalUrl || "";
        elInputSecret.value = config.signalSecret || "";
        elInputTurnUrl.value = config.turnUrl || "";
        elInputTurnUser.value = config.turnUsername || "";
        elInputTurnPass.value = config.turnCredential || "";
        elInputOpenAtLogin.checked = Boolean(config.openAtLogin);
        if (elInputAllowPcStream) {
            elInputAllowPcStream.checked = config.allowPcAudioStream !== false;
        }
        applyAudioBufferMs(config.audioBufferMs ?? 250);
        updateAudioGain();
        updatePcStreamButtonUi();
        renderTrustedDevices();
        connectSignal();
    })();
})();
