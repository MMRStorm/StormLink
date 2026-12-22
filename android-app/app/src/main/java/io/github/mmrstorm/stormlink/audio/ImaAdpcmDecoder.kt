package io.github.mmrstorm.stormlink.audio

import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Stereo IMA-ADPCM decoder matching pc-agent/src/adpcm.js bit-for-bit.
 */
object ImaAdpcmDecoder {
    const val HEADER_BYTES = 20
    const val CODEC_ADPCM = 0
    const val CODEC_OPUS = 1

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

    fun decodeStereoPacket(packet: ByteArray): ShortArray? {
        if (packet.size < HEADER_BYTES) return null
        val view = ByteBuffer.wrap(packet).order(ByteOrder.BIG_ENDIAN)
        view.int // seq
        view.int // sampleRate
        val samplesPerChannel = view.short.toInt() and 0xFFFF
        val channels = view.get().toInt() and 0xFF
        val codec = view.get().toInt() and 0xFF
        if (channels != 2 || codec != CODEC_ADPCM || packet.size < HEADER_BYTES + samplesPerChannel) {
            return null
        }

        var predL = view.short.toInt()
        var idxL = (view.get().toInt() and 0xFF).coerceIn(0, 88)
        view.get() // reserved
        var predR = view.short.toInt()
        var idxR = (view.get().toInt() and 0xFF).coerceIn(0, 88)
        view.get() // reserved

        val out = ShortArray(samplesPerChannel * 2)
        for (i in 0 until samplesPerChannel) {
            val packed = packet[HEADER_BYTES + i].toInt() and 0xFF
            val codeL = packed and 0x0F
            val codeR = (packed shr 4) and 0x0F

            val stepL = STEP_TABLE[idxL]
            var deltaL = stepL shr 3
            if ((codeL and 4) != 0) deltaL += stepL
            if ((codeL and 2) != 0) deltaL += stepL shr 1
            if ((codeL and 1) != 0) deltaL += stepL shr 2
            predL = (predL + if ((codeL and 8) != 0) -deltaL else deltaL).coerceIn(-32768, 32767)
            idxL = (idxL + INDEX_TABLE[codeL]).coerceIn(0, 88)
            out[i * 2] = predL.toShort()

            val stepR = STEP_TABLE[idxR]
            var deltaR = stepR shr 3
            if ((codeR and 4) != 0) deltaR += stepR
            if ((codeR and 2) != 0) deltaR += stepR shr 1
            if ((codeR and 1) != 0) deltaR += stepR shr 2
            predR = (predR + if ((codeR and 8) != 0) -deltaR else deltaR).coerceIn(-32768, 32767)
            idxR = (idxR + INDEX_TABLE[codeR]).coerceIn(0, 88)
            out[i * 2 + 1] = predR.toShort()
        }
        return out
    }
}
