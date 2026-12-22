package io.github.mmrstorm.stormlink.network

import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.NetworkInterface

data class DiscoveredPc(
    val wsUrl: String,
    val deviceName: String
)

/**
 * UDP broadcast discovery for StormLink PC on the local Wi-Fi network (port 26539).
 */
object LanDiscovery {
    private const val DISCOVER_PORT = 26539
    private const val DISCOVER_MAGIC = "STORMLINK_DISCOVER"

    fun discoverPc(timeoutMs: Int = 1300): DiscoveredPc? {
        var socket: DatagramSocket? = null
        return try {
            socket = DatagramSocket().apply {
                broadcast = true
                soTimeout = timeoutMs
            }

            val payload = DISCOVER_MAGIC.toByteArray(Charsets.UTF_8)
            val targets = collectBroadcastAddresses()
            for (addr in targets) {
                try {
                    val pkt = DatagramPacket(payload, payload.size, addr, DISCOVER_PORT)
                    socket.send(pkt)
                } catch (_: Throwable) {
                }
            }

            val recvBuf = ByteArray(1024)
            val reply = DatagramPacket(recvBuf, recvBuf.size)
            socket.receive(reply)

            val json = JSONObject(String(reply.data, 0, reply.length, Charsets.UTF_8))
            val service = json.optString("service")
            if (service != "stormlink") return null
            val wsPort = json.optInt("wsPort", DISCOVER_PORT)
            val senderIp = reply.address?.hostAddress ?: return null
            DiscoveredPc(
                wsUrl = "ws://$senderIp:$wsPort/ws",
                deviceName = json.optString("deviceName", "StormLink-PC")
            )
        } catch (_: Throwable) {
            null
        } finally {
            try {
                socket?.close()
            } catch (_: Throwable) {
            }
        }
    }

    private fun collectBroadcastAddresses(): List<InetAddress> {
        val result = linkedSetOf<InetAddress>()
        try {
            result.add(InetAddress.getByName("255.255.255.255"))
            val interfaces = NetworkInterface.getNetworkInterfaces()
            while (interfaces.hasMoreElements()) {
                val nif = interfaces.nextElement()
                if (!nif.isUp || nif.isLoopback) continue
                for (ia in nif.interfaceAddresses) {
                    val addr = ia.address
                    val bcast = ia.broadcast
                    if (addr is Inet4Address && bcast != null) {
                        result.add(bcast)
                    }
                }
            }
        } catch (_: Throwable) {
        }
        return result.toList()
    }
}
