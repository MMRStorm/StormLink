package io.github.mmrstorm.stormlink.config

import android.content.Context
import java.util.UUID

class BridgePrefs(context: Context) {
    private val prefs = context.getSharedPreferences("stormlink_prefs", Context.MODE_PRIVATE)

    val deviceId: String
        get() {
            val existing = prefs.getString("device_id", null)
            if (!existing.isNullOrBlank()) return existing
            val generated = "android-${UUID.randomUUID()}"
            prefs.edit().putString("device_id", generated).apply()
            return generated
        }

    var signalUrl: String
        get() = prefs.getString("signal_url", "") ?: ""
        set(value) = prefs.edit().putString("signal_url", value.trim()).apply()

    var signalSecret: String
        get() = prefs.getString("signal_secret", "") ?: ""
        set(value) = prefs.edit().putString("signal_secret", value.trim()).apply()

    var turnUrl: String
        get() = prefs.getString("turn_url", "") ?: ""
        set(value) = prefs.edit().putString("turn_url", value.trim()).apply()

    var turnUser: String
        get() = prefs.getString("turn_user", "") ?: ""
        set(value) = prefs.edit().putString("turn_user", value.trim()).apply()

    var turnPass: String
        get() = prefs.getString("turn_pass", "") ?: ""
        set(value) = prefs.edit().putString("turn_pass", value.trim()).apply()

    var includeAllPlayers: Boolean
        get() = prefs.getBoolean("include_all_players", true)
        set(value) = prefs.edit().putBoolean("include_all_players", value).apply()

    // "auto" (LAN Direct then remote server), "lan_only", or "remote_only"
    var connectionMode: String
        get() {
            val raw = prefs.getString("connection_mode", "auto") ?: "auto"
            return if (raw == "rpi_only") "remote_only" else raw
        }
        set(value) = prefs.edit().putString("connection_mode", value).apply()

    var useOpusCodec: Boolean
        get() = prefs.getBoolean("use_opus_codec", true)
        set(value) = prefs.edit().putBoolean("use_opus_codec", value).apply()

    var autoMutePcOnHeadset: Boolean
        get() = prefs.getBoolean("auto_mute_pc_on_headset", true)
        set(value) = prefs.edit().putBoolean("auto_mute_pc_on_headset", value).apply()

    var pcAudioBufferMs: Int
        get() = prefs.getInt("pc_audio_buffer_ms", 250).coerceIn(60, 1000)
        set(value) = prefs.edit().putInt("pc_audio_buffer_ms", value.coerceIn(60, 1000)).apply()
}
