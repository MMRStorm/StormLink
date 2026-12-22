package io.github.mmrstorm.stormlink.audio

import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Self-contained stereo IMA-ADPCM encoder matching pc-agent/src/adpcm.js bit-for-bit.
 * Header (20 bytes, Big-Endian) + 1 byte per stereo sample pair (low nibble = L, high nibble = R).
 */
class ImaAdpcmEncoder(private val sampleRate: Int = 48000) {
    private var predL = 0
    private var idxL = 16
    private var predR = 0
    private var idxR = 16
    private var initialized = false
    private var seq = 0

    fun reset() {
        predL = 0
        idxL = 16
        predR = 0
        idxR = 16
        initialized = false
        seq = 0
    }

    fun encodeStereoPacket(interleavedPcm16: ShortArray, numShorts: Int = interleavedPcm16.size): ByteArray {
        val samplesPerChannel = numShorts / 2
        if (samplesPerChannel <= 0) return ByteArray(0)

        if (!initialized) {
            predL = interleavedPcm16[0].toInt()
            predR = interleavedPcm16[1].toInt()
            idxL = 16
            idxR = 16
            initialized = true
        }

        val out = ByteArray(HEADER_BYTES + samplesPerChannel)
        val header = ByteBuffer.wrap(out, 0, HEADER_BYTES).order(ByteOrder.BIG_ENDIAN)
        header.putInt(seq++)
        header.putInt(sampleRate)
        header.putShort(samplesPerChannel.toShort())
        header.put(2.toByte())
        header.put(0.toByte())
        header.putShort(predL.toShort())
        header.put(idxL.toByte())
        header.put(0.toByte())
        header.putShort(predR.toShort())
        header.put(idxR.toByte())
        header.put(0.toByte())

        for (i in 0 until samplesPerChannel) {
            val l = encodeLeft(interleavedPcm16[i * 2].toInt())
            val r = encodeRight(interleavedPcm16[i * 2 + 1].toInt())
            out[HEADER_BYTES + i] = ((l and 0x0F) or ((r and 0x0F) shl 4)).toByte()
        }

        return out
    }

    private fun encodeLeft(sample: Int): Int {
        var step = STEP_TABLE[idxL]
        var diff = sample - predL
        var code = 0
        if (diff < 0) {
            code = 8
            diff = -diff
        }
        var delta = step shr 3
        if (diff >= step) {
            code = code or 4
            diff -= step
            delta += step
        }
        step = step shr 1
        if (diff >= step) {
            code = code or 2
            diff -= step
            delta += step
        }
        step = step shr 1
        if (diff >= step) {
            code = code or 1
            delta += step
        }
        predL = (predL + if ((code and 8) != 0) -delta else delta).coerceIn(-32768, 32767)
        idxL = (idxL + INDEX_TABLE[code]).coerceIn(0, 88)
        return code and 0x0F
    }

    private fun encodeRight(sample: Int): Int {
        var step = STEP_TABLE[idxR]
        var diff = sample - predR
        var code = 0
        if (diff < 0) {
            code = 8
            diff = -diff
        }
        var delta = step shr 3
        if (diff >= step) {
            code = code or 4
            diff -= step
            delta += step
        }
        step = step shr 1
        if (diff >= step) {
            code = code or 2
            diff -= step
            delta += step
        }
        step = step shr 1
        if (diff >= step) {
            code = code or 1
            delta += step
        }
        predR = (predR + if ((code and 8) != 0) -delta else delta).coerceIn(-32768, 32767)
        idxR = (idxR + INDEX_TABLE[code]).coerceIn(0, 88)
        return code and 0x0F
    }

    companion object {
        const val HEADER_BYTES = 20

        private val INDEX_TABLE = intArrayOf(
            -1, -1, -1, -1, 2, 4, 6, 8,
            -1, -1, -1, -1, 2, 4, 6, 8
        )

        private val STEP_TABLE = intArrayOf(
            7, 8, 9, 10, 11, 12, 13, 14, 16, 17,
            19, 21, 23, 25, 28, 31, 34, 37, 41, 45,
            50, 55, 60, 66, 73, 80, 88, 97, 107, 118,
            130, 143, 157, 173, 190, 209, 230, 253, 279, 307,
            337, 371, 408, 449, 494, 544, 598, 658, 724, 796,
            876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066,
            2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358,
            5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899,
            15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767
        )
    }
}
