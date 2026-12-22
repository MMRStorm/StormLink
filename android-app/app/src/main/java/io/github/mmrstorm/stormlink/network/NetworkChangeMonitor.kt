package io.github.mmrstorm.stormlink.network

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Handler
import android.os.Looper

/**
 * Detects Wi-Fi <-> Cellular transitions with a 1.5s debounce so StormLink
 * migrates its signaling/P2P session seamlessly without dropping the foreground service.
 */
class NetworkChangeMonitor(
    context: Context,
    private val onTransportChanged: (transport: String) -> Unit
) {
    private val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    private val handler = Handler(Looper.getMainLooper())
    private var started = false
    private var lastTransport: String? = null
    private var pendingRunnable: Runnable? = null

    private val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
            val transport = when {
                caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
                caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
                caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
                else -> "other"
            }
            if (lastTransport == null) {
                lastTransport = transport
                return
            }
            if (transport != lastTransport && transport != "other") {
                lastTransport = transport
                pendingRunnable?.let { handler.removeCallbacks(it) }
                pendingRunnable = Runnable {
                    if (started) onTransportChanged(transport)
                }.also { handler.postDelayed(it, 1500L) }
            }
        }
    }

    fun start() {
        if (started) return
        started = true
        lastTransport = null
        try {
            cm.registerDefaultNetworkCallback(callback)
        } catch (_: Throwable) {
            started = false
        }
    }

    fun stop() {
        if (!started) return
        started = false
        pendingRunnable?.let { handler.removeCallbacks(it) }
        pendingRunnable = null
        try {
            cm.unregisterNetworkCallback(callback)
        } catch (_: Throwable) {
        }
    }
}
