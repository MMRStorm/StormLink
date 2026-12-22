package io.github.mmrstorm.stormlink.network

import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Base64
import io.github.mmrstorm.stormlink.config.BridgePrefs
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import org.webrtc.DataChannel
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtpReceiver
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import java.nio.ByteBuffer
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

data class BridgeStatus(
    val phase: String = "Déconnecté",
    val detail: String = "Prêt à connecter en Wi-Fi direct ou via un serveur distant.",
    val verifyCode: String? = null,
    val connected: Boolean = false,
    val active: Boolean = false,
    val mode: String = "",
    val nowPlaying: String = "Média détecté : aucun"
)

class WebRtcBridgeManager(
    private val context: Context,
    private val prefs: BridgePrefs,
    private val onStatus: (BridgeStatus) -> Unit,
    private val onP2pReady: () -> Unit,
    private val onRemoteCommand: (JSONObject) -> Unit,
    private val onPcAudioPacket: (ByteArray) -> Unit = {},
    private val onModeSwitchRequested: (String) -> Unit = {}
) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private val ioExecutor = Executors.newSingleThreadExecutor()

    private val httpClient = OkHttpClient.Builder()
        .pingInterval(25, TimeUnit.SECONDS)
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .build()

    private var factory: PeerConnectionFactory? = null
    private var signalWs: WebSocket? = null
    private var peerConnection: PeerConnection? = null
    private var controlChannel: DataChannel? = null
    private var audioChannel: DataChannel? = null

    @Volatile private var sessionId: String? = null
    @Volatile private var currentMode: String = "audio_and_control"
    @Volatile private var currentTransport: String = "remote" // "lan" | "remote"
    @Volatile private var relayActive: Boolean = false
    @Volatile private var p2pConnected: Boolean = false
    @Volatile private var running: Boolean = false

    private val iceWatchdog = Runnable {
        if (!running || p2pConnected || relayActive) return@Runnable
        val sid = sessionId ?: return@Runnable
        activateRelayFallback(sid)
    }

    private fun ensureFactory(): PeerConnectionFactory {
        factory?.let { return it }
        PeerConnectionFactory.initialize(
            PeerConnectionFactory.InitializationOptions.builder(context.applicationContext)
                .createInitializationOptions()
        )
        return PeerConnectionFactory.builder()
            .createPeerConnectionFactory()
            .also { factory = it }
    }

    fun start(mode: String) {
        stop()
        currentMode = mode
        running = true
        relayActive = false
        p2pConnected = false

        val secret = prefs.signalSecret
        if (secret.isBlank()) {
            running = false
            onStatus(BridgeStatus(
                phase = "Configuration manquante",
                detail = "Renseigne le SIGNAL_SECRET (ou scanne le QR Code de StormLink PC).",
                active = false,
                mode = currentMode
            ))
            return
        }

        val connMode = prefs.connectionMode
        if (connMode == "remote_only") {
            connectViaUrl(prefs.signalUrl, "remote", "Serveur distant")
            return
        }

        onStatus(BridgeStatus(
            phase = "Recherche du PC en Wi-Fi…",
            detail = "Découverte LAN locale (port 26539)…",
            active = true,
            mode = currentMode
        ))

        ioExecutor.execute {
            val found = LanDiscovery.discoverPc(1300)
            if (!running) return@execute
            if (found != null) {
                mainHandler.post {
                    if (running) connectViaUrl(found.wsUrl, "lan", found.deviceName)
                }
            } else if (connMode == "lan_only" || prefs.signalUrl.isBlank()) {
                running = false
                mainHandler.post {
                    onStatus(BridgeStatus(
                        phase = "PC introuvable en Wi-Fi",
                        detail = if (prefs.signalUrl.isBlank())
                            "Vérifie que StormLink PC tourne sur le même Wi-Fi, ou configure un serveur distant pour la 5G."
                        else
                            "Vérifie que StormLink PC est lancé sur le même Wi-Fi ou passe en mode Auto.",
                        active = false,
                        mode = currentMode
                    ))
                }
            } else {
                mainHandler.post {
                    if (running) connectViaUrl(prefs.signalUrl, "remote", "Serveur distant")
                }
            }
        }
    }

    private fun connectViaUrl(rawUrl: String, transport: String, label: String) {
        if (rawUrl.isBlank()) {
            running = false
            onStatus(BridgeStatus(
                phase = "Configuration manquante",
                detail = "URL de signalisation vide pour $label.",
                active = false,
                mode = currentMode
            ))
            return
        }

        val httpEquiv = rawUrl
            .replaceFirst("^wss://".toRegex(RegexOption.IGNORE_CASE), "https://")
            .replaceFirst("^ws://".toRegex(RegexOption.IGNORE_CASE), "http://")
        val parsed = httpEquiv.toHttpUrlOrNull()
        if (parsed == null) {
            running = false
            onStatus(BridgeStatus(phase = "URL invalide", detail = rawUrl, active = false, mode = currentMode))
            return
        }

        val finalUrl = parsed.newBuilder()
            .setQueryParameter("token", prefs.signalSecret)
            .build()
            .toString()
            .replaceFirst("^https://", "wss://")
            .replaceFirst("^http://", "ws://")

        currentTransport = transport
        onStatus(BridgeStatus(
            phase = if (transport == "lan") "Connexion LAN directe…" else "Connexion au serveur distant…",
            detail = "$label ($rawUrl)",
            active = true,
            mode = currentMode
        ))

        val req = Request.Builder().url(finalUrl).build()
        signalWs = httpClient.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                if (!running) {
                    webSocket.close(1000, "Stopped")
                    return
                }
                val reg = JSONObject().apply {
                    put("type", "register")
                    put("role", "phone")
                    put("deviceId", prefs.deviceId)
                    put("deviceName", "${Build.MANUFACTURER} ${Build.MODEL}".trim())
                }
                webSocket.send(reg.toString())
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                if (!running) return
                try {
                    handleSignal(JSONObject(text))
                } catch (_: Throwable) {
                }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                if (!running) return
                val code = response?.code
                val msg = if (code == 401) {
                    "Secret invalide (401). Vérifie SIGNAL_SECRET."
                } else {
                    t.message ?: "Impossible de joindre $label."
                }
                cleanupPeer()
                running = false
                onStatus(BridgeStatus(
                    phase = if (transport == "lan") "Erreur LAN" else "Erreur serveur distant",
                    detail = msg,
                    active = false,
                    mode = currentMode
                ))
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                if (!running) return
                cleanupPeer()
                running = false
                onStatus(BridgeStatus(phase = "Déconnecté", detail = "Connexion $label fermée.", active = false, mode = currentMode))
            }
        })
    }

    private fun handleSignal(msg: JSONObject) {
        when (msg.optString("type")) {
            "registered" -> {
                val pcOnline = msg.optBoolean("pcOnline", false)
                if (!pcOnline) {
                    onStatus(BridgeStatus(
                        phase = "PC fixe hors-ligne",
                        detail = "Connecté au serveur distant, mais StormLink PC n'est pas lancé.",
                        active = true,
                        mode = currentMode
                    ))
                } else {
                    sendConnectRequest()
                }
            }

            "pc_status" -> {
                if (msg.optBoolean("online", false) && sessionId == null) {
                    sendConnectRequest()
                } else if (!msg.optBoolean("online", false)) {
                    cleanupPeer()
                    onStatus(BridgeStatus(
                        phase = "PC fixe hors-ligne",
                        detail = "En attente de reconnexion de StormLink PC…",
                        active = true,
                        mode = currentMode
                    ))
                }
            }

            "connect_pending" -> {
                val code = msg.optString("verifyCode")
                onStatus(BridgeStatus(
                    phase = "Approbation requise sur le PC",
                    detail = "Accepte la demande sur StormLink PC en vérifiant ce code :",
                    verifyCode = code,
                    active = true,
                    mode = currentMode
                ))
            }

            "connect_denied" -> {
                val reason = msg.optString("reason", "refused")
                cleanupPeer()
                running = false
                signalWs?.close(1000, "Denied")
                onStatus(BridgeStatus(
                    phase = "Connexion refusée",
                    detail = "Raison : $reason",
                    active = false,
                    mode = currentMode
                ))
            }

            "connect_approved" -> {
                val sid = msg.optString("sessionId")
                sessionId = sid
                onStatus(BridgeStatus(
                    phase = if (currentTransport == "lan") "Négociation P2P LAN…" else "Négociation P2P WebRTC…",
                    detail = "Approuvé par le PC. Établissement du tunnel chiffré…",
                    active = true,
                    mode = currentMode
                ))
                startWebRtcOffer(sid)
            }

            "webrtc_answer" -> {
                val payload = msg.optJSONObject("payload") ?: return
                val sdp = payload.optString("sdp")
                if (sdp.isNotEmpty()) {
                    peerConnection?.setRemoteDescription(
                        SimpleSdpObserver(),
                        SessionDescription(SessionDescription.Type.ANSWER, sdp)
                    )
                }
            }

            "webrtc_ice" -> {
                val payload = msg.optJSONObject("payload") ?: return
                val candidate = payload.optString("candidate")
                val sdpMid = payload.optString("sdpMid")
                val idx = payload.optInt("sdpMLineIndex", 0)
                if (candidate.isNotEmpty()) {
                    peerConnection?.addIceCandidate(IceCandidate(sdpMid, idx, candidate))
                }
            }

            "relay_control" -> {
                val payload = msg.optJSONObject("payload") ?: return
                val t = payload.optString("type")
                if (t == "command") {
                    onRemoteCommand(payload)
                } else if (t == "switch_mode") {
                    val m = payload.optString("mode")
                    if (m == "pc_to_phone" || m == "phone_to_pc") {
                        applyLiveMode(m)
                        onModeSwitchRequested(m)
                    }
                }
            }

            "relay_audio" -> {
                if (currentMode != "pc_to_phone") return
                val b64 = msg.optString("payload", "")
                if (b64.isEmpty()) return
                try {
                    val bytes = Base64.decode(b64, Base64.DEFAULT)
                    onPcAudioPacket(bytes)
                } catch (_: Throwable) {
                }
            }

            "session_ended" -> {
                cleanupPeer()
                onStatus(BridgeStatus(
                    phase = "Session fermée",
                    detail = "Fermée par le PC.",
                    active = false,
                    mode = currentMode
                ))
                stop()
            }
        }
    }

    private fun activateRelayFallback(sid: String) {
        if (!running || p2pConnected || relayActive || sessionId != sid) return
        relayActive = true
        mainHandler.removeCallbacks(iceWatchdog)
        val label = if (currentTransport == "lan") "Relais LAN actif" else "Relais distant (CGNAT)"
        val detail = when (currentMode) {
            "pc_to_phone" -> "Écoute PC → Tel active via relais WSS chiffré."
            "audio_and_control" -> "Audio Tel → PC + contrôles actifs via relais WSS chiffré."
            else -> "Contrôles actifs via relais WSS chiffré."
        }
        onStatus(BridgeStatus(
            phase = label,
            detail = detail,
            connected = true,
            active = true,
            mode = currentMode
        ))
        onP2pReady()
        if (currentMode == "pc_to_phone") {
            sendControlEvent(JSONObject().apply {
                put("type", "pc_audio_request")
                put("enabled", true)
            })
        }
    }

    private fun sendConnectRequest() {
        val req = JSONObject().apply {
            put("type", "connect_request")
            put("mode", currentMode)
        }
        signalWs?.send(req.toString())
    }

    private fun buildIceServers(): List<PeerConnection.IceServer> {
        val list = mutableListOf(
            PeerConnection.IceServer.builder("stun:stun.l.google.com:19302").createIceServer(),
            PeerConnection.IceServer.builder("stun:stun1.l.google.com:19302").createIceServer()
        )
        if (prefs.turnUrl.isNotBlank()) {
            val builder = PeerConnection.IceServer.builder(prefs.turnUrl)
            if (prefs.turnUser.isNotBlank()) builder.setUsername(prefs.turnUser)
            if (prefs.turnPass.isNotBlank()) builder.setPassword(prefs.turnPass)
            list.add(builder.createIceServer())
        }
        return list
    }

    private fun startWebRtcOffer(sid: String) {
        cleanupPeer()
        sessionId = sid
        relayActive = false
        p2pConnected = false
        mainHandler.postDelayed(iceWatchdog, 8000L)

        val pcf = ensureFactory()
        val rtcConfig = PeerConnection.RTCConfiguration(buildIceServers()).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
        }

        val pc = pcf.createPeerConnection(rtcConfig, object : PeerConnection.Observer {
            override fun onIceCandidate(candidate: IceCandidate) {
                val msg = JSONObject().apply {
                    put("type", "webrtc_ice")
                    put("sessionId", sid)
                    put("payload", JSONObject().apply {
                        put("candidate", candidate.sdp)
                        put("sdpMid", candidate.sdpMid)
                        put("sdpMLineIndex", candidate.sdpMLineIndex)
                    })
                }
                signalWs?.send(msg.toString())
            }

            override fun onConnectionChange(newState: PeerConnection.PeerConnectionState) {
                when (newState) {
                    PeerConnection.PeerConnectionState.CONNECTED -> {
                        mainHandler.removeCallbacks(iceWatchdog)
                        p2pConnected = true
                        relayActive = false
                        val modeLabel = if (currentTransport == "lan") "P2P Direct (LAN)" else "P2P Direct (5G)"
                        val detail = when (currentMode) {
                            "pc_to_phone" -> "Écoute du son PC en direct sur ton téléphone (solo ou partagé à 2)."
                            "audio_and_control" -> "Audio (tout son) + Contrôles musique actifs en P2P chiffré."
                            else -> "Contrôles musique actifs en P2P chiffré."
                        }
                        onStatus(BridgeStatus(
                            phase = modeLabel,
                            detail = detail,
                            connected = true,
                            active = true,
                            mode = currentMode
                        ))
                        onP2pReady()
                    }
                    PeerConnection.PeerConnectionState.FAILED -> {
                        if (!p2pConnected && signalWs != null && running) {
                            activateRelayFallback(sid)
                        } else if (!relayActive) {
                            onStatus(BridgeStatus(
                                phase = "P2P interrompu",
                                detail = "Connexion P2P perdue.",
                                active = false,
                                mode = currentMode
                            ))
                            stop()
                        }
                    }
                    PeerConnection.PeerConnectionState.DISCONNECTED -> {
                        if (!relayActive && p2pConnected) {
                            onStatus(BridgeStatus(
                                phase = "P2P interrompu",
                                detail = "Connexion P2P perdue.",
                                active = false,
                                mode = currentMode
                            ))
                            stop()
                        }
                    }
                    else -> Unit
                }
            }

            override fun onSignalingChange(s: PeerConnection.SignalingState) = Unit
            override fun onIceConnectionChange(s: PeerConnection.IceConnectionState) = Unit
            override fun onIceConnectionReceivingChange(b: Boolean) = Unit
            override fun onIceGatheringChange(s: PeerConnection.IceGatheringState) = Unit
            override fun onIceCandidatesRemoved(c: Array<out IceCandidate>) = Unit
            override fun onAddStream(s: MediaStream) = Unit
            override fun onRemoveStream(s: MediaStream) = Unit
            override fun onDataChannel(dc: DataChannel) = Unit
            override fun onRenegotiationNeeded() = Unit
            override fun onAddTrack(r: RtpReceiver, streams: Array<out MediaStream>) = Unit
        }) ?: return

        peerConnection = pc

        val ctrlInit = DataChannel.Init().apply { ordered = true }
        controlChannel = pc.createDataChannel("control", ctrlInit).also { ch ->
            ch.registerObserver(object : DataChannel.Observer {
                override fun onBufferedAmountChange(p0: Long) = Unit
                override fun onStateChange() {
                    if (ch.state() == DataChannel.State.OPEN) {
                        onP2pReady()
                        if (currentMode == "pc_to_phone") {
                            sendControlEvent(JSONObject().apply {
                                put("type", "pc_audio_request")
                                put("enabled", true)
                            })
                        }
                    }
                }
                override fun onMessage(buffer: DataChannel.Buffer) {
                    if (buffer.binary) return
                    val bytes = ByteArray(buffer.data.remaining())
                    buffer.data.get(bytes)
                    try {
                        val obj = JSONObject(String(bytes, Charsets.UTF_8))
                        val t = obj.optString("type")
                        if (t == "command") {
                            onRemoteCommand(obj)
                        } else if (t == "switch_mode") {
                            val m = obj.optString("mode")
                            if (m == "pc_to_phone" || m == "phone_to_pc") {
                                applyLiveMode(m)
                                onModeSwitchRequested(m)
                            }
                        }
                    } catch (_: Throwable) {
                    }
                }
            })
        }

        if (currentMode == "audio_and_control" || currentMode == "pc_to_phone") {
            val audioInit = DataChannel.Init().apply {
                ordered = true
                maxRetransmitTimeMs = 450
            }
            audioChannel = pc.createDataChannel("audio", audioInit).also { ch ->
                ch.registerObserver(object : DataChannel.Observer {
                    override fun onBufferedAmountChange(p0: Long) = Unit
                    override fun onStateChange() = Unit
                    override fun onMessage(buffer: DataChannel.Buffer) {
                        if (!buffer.binary || currentMode != "pc_to_phone") return
                        val bytes = ByteArray(buffer.data.remaining())
                        buffer.data.get(bytes)
                        onPcAudioPacket(bytes)
                    }
                })
            }
        }

        pc.createOffer(object : SimpleSdpObserver() {
            override fun onCreateSuccess(desc: SessionDescription) {
                pc.setLocalDescription(SimpleSdpObserver(), desc)
                val offerMsg = JSONObject().apply {
                    put("type", "webrtc_offer")
                    put("sessionId", sid)
                    put("payload", JSONObject().apply {
                        put("type", "offer")
                        put("sdp", desc.description)
                    })
                }
                signalWs?.send(offerMsg.toString())
            }
        }, MediaConstraints())
    }

    fun sendControlEvent(json: JSONObject) {
        val ch = controlChannel
        if (ch != null && ch.state() == DataChannel.State.OPEN) {
            val bytes = json.toString().toByteArray(Charsets.UTF_8)
            ch.send(DataChannel.Buffer(ByteBuffer.wrap(bytes), false))
            return
        }
        val sid = sessionId
        if (relayActive && sid != null) {
            val msg = JSONObject().apply {
                put("type", "relay_control")
                put("sessionId", sid)
                put("payload", json)
            }
            signalWs?.send(msg.toString())
        }
    }

    fun applyLiveMode(mode: String) {
        currentMode = if (mode == "pc_to_phone") "pc_to_phone" else "audio_and_control"
        val detail = if (currentMode == "pc_to_phone") {
            "Écoute du son PC en direct sur ton téléphone (solo ou partagé à 2)."
        } else {
            "Audio (tout son) + Contrôles musique actifs en P2P chiffré."
        }
        onStatus(BridgeStatus(
            phase = if (currentTransport == "lan") "P2P Direct (LAN)" else "P2P Direct (5G)",
            detail = detail,
            connected = p2pConnected || relayActive,
            active = running,
            mode = currentMode
        ))
    }

    fun sendMediaState(json: JSONObject) {
        sendControlEvent(json)
    }

    fun reconnectOnNetworkChange() {
        if (!running) return
        val mode = currentMode
        onStatus(BridgeStatus(
            phase = "Migration réseau…",
            detail = "Changement Wi-Fi / 5G détecté, reconnexion transparente…",
            active = true,
            mode = mode
        ))
        start(mode)
    }

    fun sendAudioPacket(packet: ByteArray) {
        if (currentMode != "audio_and_control") return
        val ch = audioChannel
        if (ch != null && ch.state() == DataChannel.State.OPEN) {
            if (ch.bufferedAmount() > 131072L) return
            ch.send(DataChannel.Buffer(ByteBuffer.wrap(packet), true))
            return
        }
        val sid = sessionId
        if (relayActive && sid != null) {
            val ws = signalWs ?: return
            if (ws.queueSize() > 131072L) return
            val msg = JSONObject().apply {
                put("type", "relay_audio")
                put("sessionId", sid)
                put("payload", Base64.encodeToString(packet, Base64.NO_WRAP))
            }
            ws.send(msg.toString())
        }
    }

    private fun cleanupPeer() {
        mainHandler.removeCallbacks(iceWatchdog)
        sessionId = null
        relayActive = false
        p2pConnected = false
        try { controlChannel?.close() } catch (_: Throwable) {}
        controlChannel = null
        try { audioChannel?.close() } catch (_: Throwable) {}
        audioChannel = null
        try { peerConnection?.close() } catch (_: Throwable) {}
        peerConnection = null
    }

    fun stop() {
        if (currentMode == "pc_to_phone" && sessionId != null) {
            try {
                sendControlEvent(JSONObject().apply {
                    put("type", "pc_audio_request")
                    put("enabled", false)
                })
            } catch (_: Throwable) {}
        }
        running = false
        val sid = sessionId
        if (sid != null) {
            try {
                signalWs?.send(JSONObject().apply {
                    put("type", "session_end")
                    put("sessionId", sid)
                }.toString())
            } catch (_: Throwable) {}
        }
        cleanupPeer()
        try { signalWs?.close(1000, "Stopped") } catch (_: Throwable) {}
        signalWs = null
    }

    private open class SimpleSdpObserver : SdpObserver {
        override fun onCreateSuccess(desc: SessionDescription) = Unit
        override fun onSetSuccess() = Unit
        override fun onCreateFailure(error: String?) = Unit
        override fun onSetFailure(error: String?) = Unit
    }
}
