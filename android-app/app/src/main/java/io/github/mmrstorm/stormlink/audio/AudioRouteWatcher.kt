package io.github.mmrstorm.stormlink.audio

import android.content.Context
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper

/**
 * Monitors Bluetooth/wired/USB headsets on Android so StormLink can auto-pause
 * PC audio playback when the user switches to personal headphones.
 */
class AudioRouteWatcher(
    context: Context,
    private val onHeadsetChanged: (connected: Boolean, deviceName: String?) -> Unit
) {
    private val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private val handler = Handler(Looper.getMainLooper())
    private var started = false
    private var lastConnected: Boolean? = null

    private val callback = object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>?) {
            checkRoute()
        }

        override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>?) {
            checkRoute()
        }
    }

    fun start() {
        if (started) return
        started = true
        lastConnected = null
        audioManager.registerAudioDeviceCallback(callback, handler)
        checkRoute()
    }

    fun stop() {
        if (!started) return
        started = false
        try {
            audioManager.unregisterAudioDeviceCallback(callback)
        } catch (_: Throwable) {
        }
    }

    fun currentHeadset(): Pair<Boolean, String?> {
        val outputs = audioManager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
        val headset = outputs.firstOrNull { isHeadsetType(it.type) }
        return if (headset != null) {
            val label = headset.productName?.toString()?.takeIf { it.isNotBlank() } ?: "Casque"
            true to label
        } else {
            false to null
        }
    }

    private fun checkRoute() {
        val (connected, name) = currentHeadset()
        if (lastConnected != connected) {
            lastConnected = connected
            onHeadsetChanged(connected, name)
        }
    }

    private fun isHeadsetType(type: Int): Boolean {
        if (type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP ||
            type == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
            type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
            type == AudioDeviceInfo.TYPE_USB_HEADSET
        ) {
            return true
        }
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
            (type == AudioDeviceInfo.TYPE_BLE_HEADSET || type == AudioDeviceInfo.TYPE_BLE_SPEAKER)
    }
}
