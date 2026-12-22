package io.github.mmrstorm.stormlink.media

import android.content.Context
import android.graphics.Bitmap
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.Rating
import android.media.session.MediaController
import android.media.session.MediaSessionManager
import android.media.session.PlaybackState
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.security.MessageDigest

class MediaSessionMonitor(
    private val context: Context,
    private val includeAllPlayers: () -> Boolean,
    private val onStateChanged: (JSONObject, String) -> Unit
) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private val mediaSessionManager =
        context.getSystemService(Context.MEDIA_SESSION_SERVICE) as MediaSessionManager
    private val audioManager =
        context.getSystemService(Context.AUDIO_SERVICE) as AudioManager

    private var activeController: MediaController? = null
    private var lastCoverHash: String = ""
    private var lastQueueHash: String = ""
    private var started = false

    private val controllerCallback = object : MediaController.Callback() {
        override fun onMetadataChanged(metadata: MediaMetadata?) {
            emitCurrentState(forceCover = false)
        }

        override fun onPlaybackStateChanged(state: PlaybackState?) {
            emitCurrentState(forceCover = false)
        }

        override fun onQueueChanged(queue: MutableList<android.media.session.MediaSession.QueueItem>?) {
            emitCurrentState(forceCover = false)
        }
    }

    private val sessionsChangedListener =
        MediaSessionManager.OnActiveSessionsChangedListener { controllers ->
            selectController(controllers.orEmpty())
        }

    // Some Android OEM ROMs occasionally skip OnActiveSessionsChangedListener callbacks,
    // so we actively refresh active sessions + notification fallback every 1.5 s.
    private val periodicSync = object : Runnable {
        override fun run() {
            if (!started) return
            refreshSessions()
            mainHandler.postDelayed(this, 1500L)
        }
    }

    fun start() {
        if (started) return
        started = true
        StormNotificationListenerService.onMediaNotificationChanged = {
            mainHandler.post { if (started) refreshSessions() }
        }

        if (!StormNotificationListenerService.isEnabled(context)) {
            emitNoAccessDiagnostic()
            mainHandler.postDelayed(periodicSync, 1500L)
            return
        }

        registerSessionListener()
        refreshSessions()
        mainHandler.postDelayed(periodicSync, 1500L)
    }

    fun stop() {
        if (!started) return
        started = false
        StormNotificationListenerService.onMediaNotificationChanged = null
        mainHandler.removeCallbacks(periodicSync)
        try {
            mediaSessionManager.removeOnActiveSessionsChangedListener(sessionsChangedListener)
        } catch (_: Throwable) {
        }
        detachController()
    }

    fun emitFullSnapshot() {
        refreshSessions(forceCover = true)
    }

    private fun registerSessionListener() {
        val comp = StormNotificationListenerService.componentName(context)
        try {
            mediaSessionManager.removeOnActiveSessionsChangedListener(sessionsChangedListener)
        } catch (_: Throwable) {
        }
        try {
            mediaSessionManager.addOnActiveSessionsChangedListener(sessionsChangedListener, comp, mainHandler)
        } catch (_: SecurityException) {
            emitNoAccessDiagnostic()
        }
    }

    private fun emitNoAccessDiagnostic() {
        val payload = JSONObject().apply {
            put("type", "media_state")
            put("song", JSONObject.NULL)
        }
        onStateChanged(payload, "Accès notifications non activé (requis pour détecter la musique)")
    }

    private fun refreshSessions(forceCover: Boolean = false) {
        if (!StormNotificationListenerService.isEnabled(context)) {
            emitNoAccessDiagnostic()
            return
        }
        val comp = StormNotificationListenerService.componentName(context)
        val controllers = try {
            mediaSessionManager.getActiveSessions(comp).orEmpty()
        } catch (_: Throwable) {
            emptyList()
        }

        if (controllers.isNotEmpty()) {
            selectController(controllers, forceCover)
            return
        }

        // Fallback via NotificationListenerService.activeNotifications (works on aggressive OEM ROMs)
        val fallback = StormNotificationListenerService.findActiveMediaFallback(MUSIC_APPS.keys)
        if (fallback != null && fallback.token != null) {
            val ctrl = try {
                MediaController(context, fallback.token)
            } catch (_: Throwable) {
                null
            }
            if (ctrl != null) {
                selectController(listOf(ctrl), forceCover)
                return
            }
        }

        detachController()
        emitCurrentState(forceCover, fallback)
    }

    private fun selectController(controllers: List<MediaController>, forceCover: Boolean = false) {
        val allowAll = includeAllPlayers()
        val musicCtrls = controllers.filter { MUSIC_APPS.containsKey(it.packageName) }
        val otherCtrls = if (allowAll) controllers.filter { !MUSIC_APPS.containsKey(it.packageName) } else emptyList()

        // Prefer actively playing music app -> paused music app -> playing other media -> any other media
        val chosen = musicCtrls.firstOrNull { isActivelyPlaying(it) }
            ?: musicCtrls.firstOrNull { hasTitle(it) }
            ?: musicCtrls.firstOrNull()
            ?: otherCtrls.firstOrNull { isActivelyPlaying(it) }
            ?: otherCtrls.firstOrNull { hasTitle(it) }
            ?: otherCtrls.firstOrNull()

        if (chosen?.sessionToken != activeController?.sessionToken) {
            detachController()
            activeController = chosen
            activeController?.registerCallback(controllerCallback, mainHandler)
            lastCoverHash = ""
            lastQueueHash = ""
        }
        emitCurrentState(forceCover = forceCover)
    }

    private fun isActivelyPlaying(ctrl: MediaController): Boolean {
        val s = ctrl.playbackState?.state ?: return false
        return s == PlaybackState.STATE_PLAYING || s == PlaybackState.STATE_BUFFERING
    }

    private fun hasTitle(ctrl: MediaController): Boolean {
        return !ctrl.metadata?.getString(MediaMetadata.METADATA_KEY_TITLE).isNullOrBlank()
    }

    private fun detachController() {
        try {
            activeController?.unregisterCallback(controllerCallback)
        } catch (_: Throwable) {
        }
        activeController = null
    }

    fun executeCommand(cmd: JSONObject) {
        val action = cmd.optString("action")
        val ctrl = activeController
        val controls = ctrl?.transportControls

        when (action) {
            "toggle-play" -> {
                val isPlaying = ctrl?.playbackState?.state == PlaybackState.STATE_PLAYING
                if (isPlaying) controls?.pause() else controls?.play()
            }
            "next" -> controls?.skipToNext()
            "previous" -> controls?.skipToPrevious()
            "seek-to" -> {
                val sec = cmd.optLong("seconds", -1L)
                if (sec >= 0L) controls?.seekTo(sec * 1000L)
            }
            "volume" -> {
                val pct = cmd.optInt("volume", -1)
                if (pct in 0..100) {
                    val max = audioManager.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
                    val target = ((pct / 100.0) * max).toInt().coerceIn(0, max)
                    audioManager.setStreamVolume(AudioManager.STREAM_MUSIC, target, 0)
                }
            }
            "toggle-mute" -> {
                val muted = audioManager.isStreamMute(AudioManager.STREAM_MUSIC)
                audioManager.adjustStreamVolume(
                    AudioManager.STREAM_MUSIC,
                    if (muted) AudioManager.ADJUST_UNMUTE else AudioManager.ADJUST_MUTE,
                    0
                )
            }
            "like" -> {
                val rating = ctrl?.metadata?.getRating(MediaMetadata.METADATA_KEY_USER_RATING)
                val liked = rating?.hasHeart() == true || rating?.isThumbUp == true
                val nextRating = if (liked) Rating.newThumbRating(false) else Rating.newThumbRating(true)
                try {
                    controls?.setRating(nextRating)
                } catch (_: Throwable) {
                }
                triggerCustomAction(ctrl, listOf("like", "thumb", "favorite", "heart"))
            }
            "shuffle" -> {
                triggerCustomAction(ctrl, listOf("shuffle", "random"))
            }
            "switch-repeat" -> {
                triggerCustomAction(ctrl, listOf("repeat", "loop"))
            }
            "play-queue-item" -> {
                val id = cmd.optLong("id", -1L)
                if (id >= 0L) {
                    try { controls?.skipToQueueItem(id) } catch (_: Throwable) {}
                }
            }
            "play-search" -> {
                val query = cmd.optString("query").trim()
                if (query.isNotEmpty()) {
                    try { controls?.playFromSearch(query, Bundle()) } catch (_: Throwable) {}
                }
            }
        }
        mainHandler.postDelayed({ emitCurrentState(forceCover = false) }, 200L)
    }

    private fun triggerCustomAction(ctrl: MediaController?, keywords: List<String>) {
        val actions = ctrl?.playbackState?.customActions ?: return
        val match = actions.firstOrNull { act ->
            val hay = "${act.action} ${act.name}".lowercase()
            keywords.any { hay.contains(it) }
        } ?: return
        try {
            ctrl.transportControls.sendCustomAction(match, match.extras)
        } catch (_: Throwable) {
        }
    }

    private fun emitCurrentState(forceCover: Boolean, fallback: FallbackMediaNotification? = null) {
        val maxVol = audioManager.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
        val curVol = audioManager.getStreamVolume(AudioManager.STREAM_MUSIC)
        val volPct = ((curVol.toDouble() / maxVol.toDouble()) * 100.0).toInt().coerceIn(0, 100)
        val isMuted = audioManager.isStreamMute(AudioManager.STREAM_MUSIC) || curVol == 0

        val ctrl = activeController
        val meta = ctrl?.metadata
        val pb = ctrl?.playbackState

        val payload = JSONObject()
        payload.put("type", "media_state")
        payload.put("volume", volPct)
        payload.put("isMuted", isMuted)

        val userRating = meta?.getRating(MediaMetadata.METADATA_KEY_USER_RATING)
        if (userRating != null && userRating.isRated) {
            payload.put("likeState", if (userRating.hasHeart() || userRating.isThumbUp) "LIKE" else "DISLIKE")
        } else {
            payload.put("likeState", JSONObject.NULL)
        }

        val sourcePkg = ctrl?.packageName ?: fallback?.packageName.orEmpty()
        val isMusic = MUSIC_APPS.containsKey(sourcePkg)
        val sourceApp = MUSIC_APPS[sourcePkg] ?: sourcePkg.substringAfterLast('.').replaceFirstChar { it.uppercase() }

        val title = meta?.getString(MediaMetadata.METADATA_KEY_TITLE)?.trim()?.takeIf { it.isNotEmpty() }
            ?: fallback?.title?.takeIf { it.isNotEmpty() }
            ?: ""

        if (title.isEmpty()) {
            payload.put("song", JSONObject.NULL)
            if (lastCoverHash.isNotEmpty()) {
                lastCoverHash = ""
                payload.put("clearCover", true)
            }
            val label = if (sourcePkg.isNotEmpty()) {
                "Session détectée ($sourceApp) — aucun titre exposé"
            } else {
                "Média détecté : aucun"
            }
            onStateChanged(payload, label)
            return
        }

        val artist = meta?.getString(MediaMetadata.METADATA_KEY_ARTIST)?.trim()
            ?: meta?.getString(MediaMetadata.METADATA_KEY_ALBUM_ARTIST)?.trim()
            ?: fallback?.artist.orEmpty()
        val album = meta?.getString(MediaMetadata.METADATA_KEY_ALBUM)?.trim().orEmpty()
        val durationMs = meta?.getLong(MediaMetadata.METADATA_KEY_DURATION) ?: 0L
        val durationSec = (durationMs / 1000L).coerceAtLeast(0L)

        val isPlaying = pb?.state == PlaybackState.STATE_PLAYING || (pb == null && fallback != null)
        var posMs = pb?.position ?: 0L
        if (isPlaying && pb != null && pb.lastPositionUpdateTime > 0L) {
            val delta = SystemClock.elapsedRealtime() - pb.lastPositionUpdateTime
            val speed = if (pb.playbackSpeed > 0f) pb.playbackSpeed else 1f
            posMs += (delta * speed).toLong()
        }
        val elapsedSec = (posMs / 1000L).coerceIn(0L, if (durationSec > 0L) durationSec else Long.MAX_VALUE)

        val songObj = JSONObject().apply {
            put("title", title)
            put("artist", artist)
            put("album", album)
            put("songDuration", durationSec)
            put("elapsedSeconds", elapsedSec)
            put("isPaused", !isPlaying)
            put("videoId", "")
            put("url", "")
            put("sourcePackage", sourcePkg)
            put("sourceApp", sourceApp)
            put("isMusicPlayer", isMusic)
        }
        payload.put("song", songObj)

        // Emit media queue (up to 25 items) for Discord playlist/queue selector
        val queueItems = ctrl?.queue.orEmpty().take(25)
        val queueArr = JSONArray()
        val qHashBuilder = StringBuilder()
        for (item in queueItems) {
            val desc = item.description ?: continue
            val qTitle = desc.title?.toString()?.trim().orEmpty()
            if (qTitle.isEmpty()) continue
            val qArtist = desc.subtitle?.toString()?.trim().orEmpty()
            queueArr.put(JSONObject().apply {
                put("id", item.queueId)
                put("title", qTitle)
                put("artist", qArtist)
            })
            qHashBuilder.append(item.queueId).append(':').append(qTitle).append('|')
        }
        val qHash = qHashBuilder.toString()
        if (forceCover || qHash != lastQueueHash) {
            lastQueueHash = qHash
            payload.put("queue", queueArr)
        }

        val art = meta?.getBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART)
            ?: meta?.getBitmap(MediaMetadata.METADATA_KEY_ART)
        if (art != null) {
            val encoded = encodeCoverJpeg(art)
            if (encoded != null && (forceCover || encoded.first != lastCoverHash)) {
                lastCoverHash = encoded.first
                payload.put("coverBase64", encoded.second)
                payload.put("coverMime", "image/jpeg")
            }
        } else if (lastCoverHash.isNotEmpty()) {
            lastCoverHash = ""
            payload.put("clearCover", true)
        }

        val diagLabel = if (isMusic) {
            "$sourceApp : $title" + if (artist.isNotEmpty()) " — $artist" else ""
        } else {
            "Audio actif : $sourceApp ($title) — masqué sur Discord"
        }
        onStateChanged(payload, diagLabel)
    }

    private fun encodeCoverJpeg(bitmap: Bitmap): Pair<String, String>? {
        return try {
            val scaled = Bitmap.createScaledBitmap(bitmap, 256, 256, true)
            val baos = ByteArrayOutputStream()
            scaled.compress(Bitmap.CompressFormat.JPEG, 78, baos)
            if (scaled !== bitmap) scaled.recycle()
            val bytes = baos.toByteArray()
            val hash = MessageDigest.getInstance("SHA-1").digest(bytes)
                .take(8).joinToString("") { "%02x".format(it) }
            val b64 = Base64.encodeToString(bytes, Base64.NO_WRAP)
            hash to b64
        } catch (_: Throwable) {
            null
        }
    }

    companion object {
        val MUSIC_APPS = mapOf(
            "com.google.android.apps.youtube.music" to "YouTube Music",
            "app.revanced.android.apps.youtube.music" to "YouTube Music ReVanced",
            "app.rvx.android.apps.youtube.music" to "YouTube Music RVX",
            "com.metrolist.music" to "Metrolist",
            "com.zionhuang.music" to "InnerTune / Metrolist",
            "com.dd3boh.outertune" to "OuterTune",
            "it.fast4x.rimusic" to "RiMusic",
            "com.maxrave.simpmusic" to "SimpMusic",
            "com.spotify.music" to "Spotify",
            "com.spotify.lite" to "Spotify Lite",
            "deezer.android.app" to "Deezer",
            "com.soundcloud.android" to "SoundCloud",
            "com.apple.android.music" to "Apple Music",
            "com.aspiro.tidal" to "Tidal",
            "com.amazon.mp3" to "Amazon Music",
            "com.qobuz.music" to "Qobuz",
            "com.maxmpz.audioplayer" to "Poweramp",
            "in.krosbits.musicolet" to "Musicolet",
            "com.aimp.player" to "AIMP",
            "org.videolan.vlc" to "VLC",
            "com.sec.android.app.music" to "Samsung Music",
            "com.miui.player" to "Mi Music",
            "com.piyush.music" to "Oto Music",
            "com.bandcamp.android" to "Bandcamp",
            "au.com.shiftyjelly.pocketcasts" to "Pocket Casts",
            "com.audible.application" to "Audible"
        )
    }
}
