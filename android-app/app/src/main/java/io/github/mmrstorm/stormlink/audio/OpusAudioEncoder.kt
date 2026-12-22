package io.github.mmrstorm.stormlink.audio

import android.media.MediaCodec
import android.media.MediaFormat
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Hardware/platform Opus encoder (48 kHz stereo, 128 kbps) via Android MediaCodec.
 * Emits packets sharing the 20-byte StormLink header with codecFlag = 1 (OPUS).
 */
class OpusAudioEncoder(
    private val sampleRate: Int = 48000,
    private val bitrate: Int = 128000
) {
    private var codec: MediaCodec? = null
    private var seq = 0
    private var presentationTimeUs = 0L

    fun start(): Boolean {
        stop()
        return try {
            val format = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_OPUS, sampleRate, 2).apply {
                setInteger(MediaFormat.KEY_BIT_RATE, bitrate)
                setInteger(MediaFormat.KEY_COMPLEXITY, 5)
                setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 1920 * 2 * 2)
            }
            val encoder = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_OPUS)
            encoder.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            encoder.start()
            codec = encoder
            seq = 0
            presentationTimeUs = 0L
            true
        } catch (_: Throwable) {
            stop()
            false
        }
    }

    fun encodeFrame(interleavedPcm16: ShortArray, numShorts: Int, onPacket: (ByteArray) -> Unit): Boolean {
        val encoder = codec ?: return false
        return try {
            val inputIndex = encoder.dequeueInputBuffer(5000L)
            if (inputIndex >= 0) {
                val inBuf = encoder.getInputBuffer(inputIndex) ?: return false
                inBuf.clear()
                inBuf.order(ByteOrder.LITTLE_ENDIAN)
                val shortBuf = inBuf.asShortBuffer()
                shortBuf.put(interleavedPcm16, 0, numShorts)
                val byteCount = numShorts * 2
                val samplesPerChannel = numShorts / 2
                encoder.queueInputBuffer(inputIndex, 0, byteCount, presentationTimeUs, 0)
                presentationTimeUs += (samplesPerChannel * 1_000_000L) / sampleRate
            }

            val info = MediaCodec.BufferInfo()
            while (true) {
                val outIndex = encoder.dequeueOutputBuffer(info, 0L)
                if (outIndex < 0) break
                val outBuf = encoder.getOutputBuffer(outIndex)
                val isConfig = (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0
                if (outBuf != null && info.size > 0 && !isConfig) {
                    val opusBytes = ByteArray(info.size)
                    outBuf.position(info.offset)
                    outBuf.limit(info.offset + info.size)
                    outBuf.get(opusBytes)
                    val packet = wrapPacket(opusBytes, numShorts / 2)
                    onPacket(packet)
                }
                encoder.releaseOutputBuffer(outIndex, false)
            }
            true
        } catch (_: Throwable) {
            false
        }
    }

    private fun wrapPacket(opusPayload: ByteArray, samplesPerChannel: Int): ByteArray {
        val out = ByteArray(HEADER_BYTES + opusPayload.size)
        val header = ByteBuffer.wrap(out, 0, HEADER_BYTES).order(ByteOrder.BIG_ENDIAN)
        header.putInt(seq++)
        header.putInt(sampleRate)
        header.putShort(samplesPerChannel.toShort())
        header.put(2.toByte())
        header.put(CODEC_OPUS.toByte())
        System.arraycopy(opusPayload, 0, out, HEADER_BYTES, opusPayload.size)
        return out
    }

    fun stop() {
        val encoder = codec ?: return
        codec = null
        try {
            encoder.stop()
        } catch (_: Throwable) {
        }
        try {
            encoder.release()
        } catch (_: Throwable) {
        }
    }

    companion object {
        const val HEADER_BYTES = 20
        const val CODEC_OPUS = 1
    }
}
