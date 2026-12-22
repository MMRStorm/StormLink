package io.github.mmrstorm.stormlink.service

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import io.github.mmrstorm.stormlink.audio.AudioRouteWatcher
import io.github.mmrstorm.stormlink.audio.PcAudioPlayer
import io.github.mmrstorm.stormlink.audio.PlaybackAudioCapturer
import io.github.mmrstorm.stormlink.config.BridgePrefs
import io.github.mmrstorm.stormlink.media.MediaSessionMonitor
import io.github.mmrstorm.stormlink.network.BridgeStatus
import io.github.mmrstorm.stormlink.network.NetworkChangeMonitor
import io.github.mmrstorm.stormlink.network.WebRtcBridgeManager
import io.github.mmrstorm.stormlink.ui.MainActivity
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import org.json.JSONObject

class BridgeForegroundService : Service() {
    private lateinit var prefs: BridgePrefs
    private var bridgeManager: WebRtcBridgeManager? = null
    private var mediaMonitor: MediaSessionMonitor? = null
    private var mediaProjection: MediaProjection? = null
    private var audioCapturer: PlaybackAudioCapturer? = null
    private var pcAudioPlayer: PcAudioPlayer? = null
    private var audioRouteWatcher: AudioRouteWatcher? = null
    private var networkMonitor: NetworkChangeMonitor? = null
    private var headsetConnected: Boolean = false
    private var headsetName: String? = null

    override fun onCreate() {
        super.onCreate()
        prefs = BridgePrefs(this)
        ensureNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                stopAll()
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
                return START_NOT_STICKY
            }

            ACTION_UPDATE_BUFFER -> {
                val ms = intent.getIntExtra(EXTRA_BUFFER_MS, prefs.pcAudioBufferMs)
                pcAudioPlayer?.setBufferMs(ms)
                return START_NOT_STICKY
            }

            ACTION_START -> {
                val mode = intent.getStringExtra(EXTRA_MODE)
                    ?: if (intent.getBooleanExtra(EXTRA_WITH_AUDIO, false)) "audio_and_control" else "control_only"
                val needsProjection = mode == "audio_and_control"

                val fgsType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    if (needsProjection) {
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION or
                            ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
                    } else {
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
                    }
                } else {
                    0
                }

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    startForeground(NOTIF_ID, buildNotification("Connexion en cours…"), fgsType)
                } else {
                    startForeground(NOTIF_ID, buildNotification("Connexion en cours…"))
                }

                stopAll()

                if (needsProjection) {
                    val resultCode = intent.getIntExtra(EXTRA_PROJ_CODE, Activity.RESULT_CANCELED)
                    @Suppress("DEPRECATION")
                    val projData: Intent? = intent.getParcelableExtra(EXTRA_PROJ_DATA)
                    if (resultCode == Activity.RESULT_OK && projData != null) {
                        val mpm = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
                        mediaProjection = mpm.getMediaProjection(resultCode, projData)
                    }
                }

                if (mode == "pc_to_phone") {
                    pcAudioPlayer = PcAudioPlayer(prefs.pcAudioBufferMs).also { it.start() }
                }

                val manager = WebRtcBridgeManager(
                    context = this,
                    prefs = prefs,
                    onStatus = { status ->
                        _status.value = status.copy(nowPlaying = _status.value.nowPlaying)
                        updateNotification(status.phase)
                        StormQuickSettingsTile.requestRefresh(this)
                    },
                    onP2pReady = {
                        mediaMonitor?.emitFullSnapshot()
                        if (mode == "audio_and_control") {
                            sendAudioRouteState()
                            if (audioCapturer == null && mediaProjection != null) {
                                audioCapturer = PlaybackAudioCapturer(
                                    mediaProjection = mediaProjection!!,
                                    preferOpus = prefs.useOpusCodec
                                ) { pkt ->
                                    bridgeManager?.sendAudioPacket(pkt)
                                }.also {
                                    it.setPaused(prefs.autoMutePcOnHeadset && headsetConnected)
                                    it.start()
                                }
                            }
                        }
                    },
                    onRemoteCommand = { cmd ->
                        mediaMonitor?.executeCommand(cmd)
                    },
                    onPcAudioPacket = { pkt ->
                        pcAudioPlayer?.pushPacket(pkt)
                    },
                    onModeSwitchRequested = { nextMode ->
                        if (nextMode == "pc_to_phone") {
                            audioCapturer?.setPaused(true)
                            if (pcAudioPlayer == null) {
                                pcAudioPlayer = PcAudioPlayer(prefs.pcAudioBufferMs).also { it.start() }
                            }
                        } else {
                            pcAudioPlayer?.stop()
                            pcAudioPlayer = null
                            audioCapturer?.setPaused(prefs.autoMutePcOnHeadset && headsetConnected)
                        }
                    }
                )
                bridgeManager = manager

                mediaMonitor = MediaSessionMonitor(
                    context = this,
                    includeAllPlayers = { prefs.includeAllPlayers },
                    onStateChanged = { stateJson, diagLabel ->
                        _status.value = _status.value.copy(nowPlaying = diagLabel)
                        bridgeManager?.sendMediaState(stateJson)
                    }
                ).also { it.start() }

                if (mode == "audio_and_control") {
                    audioRouteWatcher = AudioRouteWatcher(this) { connected, name ->
                        headsetConnected = connected
                        headsetName = name
                        val shouldPause = prefs.autoMutePcOnHeadset && connected
                        audioCapturer?.setPaused(shouldPause)
                        sendAudioRouteState()
                    }.also { it.start() }
                }

                networkMonitor = NetworkChangeMonitor(this) {
                    bridgeManager?.reconnectOnNetworkChange()
                }.also { it.start() }

                manager.start(mode)
            }
        }
        return START_NOT_STICKY
    }

    private fun sendAudioRouteState() {
        val paused = prefs.autoMutePcOnHeadset && headsetConnected
        val payload = JSONObject().apply {
            put("type", "audio_route")
            put("headsetConnected", paused)
            put("deviceName", headsetName ?: "Casque")
        }
        bridgeManager?.sendControlEvent(payload)
    }

    private fun stopAll() {
        networkMonitor?.stop()
        networkMonitor = null
        audioRouteWatcher?.stop()
        audioRouteWatcher = null
        headsetConnected = false
        headsetName = null
        pcAudioPlayer?.stop()
        pcAudioPlayer = null
        audioCapturer?.stop()
        audioCapturer = null
        try { mediaProjection?.stop() } catch (_: Throwable) {}
        mediaProjection = null
        mediaMonitor?.stop()
        mediaMonitor = null
        bridgeManager?.stop()
        bridgeManager = null
        _status.value = BridgeStatus()
        StormQuickSettingsTile.requestRefresh(this)
    }

    override fun onDestroy() {
        stopAll()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun ensureNotificationChannel() {
        val nm = getSystemService(NotificationManager::class.java)
        val channel = NotificationChannel(
            CHANNEL_ID,
            "StormLink P2P",
            NotificationManager.IMPORTANCE_LOW
        )
        nm.createNotificationChannel(channel)
    }

    private fun buildNotification(text: String): Notification {
        val openIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val stopIntent = PendingIntent.getService(
            this,
            1,
            Intent(this, BridgeForegroundService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentTitle("StormLink")
            .setContentText(text)
            .setOngoing(true)
            .setContentIntent(openIntent)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Déconnecter", stopIntent)
            .build()
    }

    private fun updateNotification(text: String) {
        val nm = getSystemService(NotificationManager::class.java)
        nm.notify(NOTIF_ID, buildNotification(text))
    }

    companion object {
        const val ACTION_START = "io.github.mmrstorm.stormlink.START"
        const val ACTION_STOP = "io.github.mmrstorm.stormlink.STOP"
        const val ACTION_UPDATE_BUFFER = "io.github.mmrstorm.stormlink.UPDATE_BUFFER"
        const val EXTRA_MODE = "mode"
        const val EXTRA_WITH_AUDIO = "with_audio"
        const val EXTRA_PROJ_CODE = "proj_code"
        const val EXTRA_PROJ_DATA = "proj_data"
        const val EXTRA_BUFFER_MS = "buffer_ms"
        private const val CHANNEL_ID = "stormlink_service"
        private const val NOTIF_ID = 2048

        private val _status = MutableStateFlow(BridgeStatus())
        val status: StateFlow<BridgeStatus> = _status
    }
}
