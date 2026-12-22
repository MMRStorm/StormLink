package io.github.mmrstorm.stormlink.audio

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.media.MediaCodec
import android.media.MediaFormat
import android.os.Process
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/**
 * Plays incoming PC -> Phone audio packets (20-byte header, Opus 128 kbps or IMA-ADPCM fallback)
 * through a configurable anti-dropout ring buffer into an Android AudioTrack.
 */
class PcAudioPlayer(initialBufferMs: Int = 250) {
    private val running = AtomicBoolean(false)
    private val targetBufferMs = AtomicInteger(initialBufferMs.coerceIn(60, 1000))
    private val lock = Object()

    // 48 kHz * 3 s * 2 channels = 288,000 shorts capacity
    private val capacityShorts = SAMPLE_RATE * 3 * 2
    private val ring = ShortArray(capacityShorts)
    private var readPos = 0
    private var writePos = 0
    private var available = 0
    private var primed = false
    private var lastL = 0f
    private var lastR = 0f

    private var audioTrack: AudioTrack? = null
    private var playThread: Thread? = null
    private var opusDecoder: MediaCodec? = null
    private var opusPtsUs = 0L

    fun setBufferMs(ms: Int) {
        targetBufferMs.set(ms.coerceIn(60, 1000))
    }

    fun start() {
        if (!running.compareAndSet(false, true)) return
        synchronized(lock) {
            readPos = 0
            writePos = 0
            available = 0
            primed = false
            lastL = 0f
            lastR = 0f
        }

        val minBuf = AudioTrack.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_OUT_STEREO,
            AudioFormat.ENCODING_PCM_16BIT
        ).coerceAtLeast(CHUNK_SHORTS * 2 * 4)

        val track = AudioTrack.Builder()
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                    .build()
            )
            .setAudioFormat(
                AudioFormat.Builder()
                    .setSampleRate(SAMPLE_RATE)
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setChannelMask(AudioFormat.CHANNEL_OUT_STEREO)
                    .build()
            )
            .setBufferSizeInBytes(minBuf * 2)
            .setTransferMode(AudioTrack.MODE_STREAM)
            .build()

        audioTrack = track
        track.play()

        playThread = Thread({
            Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO)
            val chunk = ShortArray(CHUNK_SHORTS)
            while (running.get()) {
                var hadAudio = false
                synchronized(lock) {
                    if (primed && available >= CHUNK_SHORTS) {
                        for (i in 0 until CHUNK_SHORTS) {
                            chunk[i] = ring[readPos]
                            readPos = (readPos + 1) % capacityShorts
                        }
                        available -= CHUNK_SHORTS
                        lastL = chunk[CHUNK_SHORTS - 2].toFloat()
                        lastR = chunk[CHUNK_SHORTS - 1].toFloat()
                        hadAudio = true
                    } else {
                        if (available == 0) primed = false
                        var i = 0
                        while (i < CHUNK_SHORTS) {
                            lastL *= 0.92f
                            lastR *= 0.92f
                            chunk[i] = lastL.toInt().coerceIn(-32768, 32767).toShort()
                            chunk[i + 1] = lastR.toInt().coerceIn(-32768, 32767).toShort()
                            i += 2
                        }
                    }
                }
                if (running.get()) {
                    try {
                        track.write(chunk, 0, CHUNK_SHORTS, AudioTrack.WRITE_BLOCKING)
                    } catch (_: Throwable) {
                        break
                    }
                    if (!hadAudio) {
                        try {
                            Thread.sleep(2)
                        } catch (_: InterruptedException) {
                            break
                        }
                    }
                }
            }
        }, "StormLink-PcAudioPlayer").also { it.start() }
    }

    fun pushPacket(packet: ByteArray) {
        if (!running.get() || packet.size <= ImaAdpcmDecoder.HEADER_BYTES) return
        val codec = packet[11].toInt() and 0xFF
        if (codec == ImaAdpcmDecoder.CODEC_OPUS) {
            decodeAndPushOpus(packet, ImaAdpcmDecoder.HEADER_BYTES, packet.size - ImaAdpcmDecoder.HEADER_BYTES)
        } else {
            val pcm = ImaAdpcmDecoder.decodeStereoPacket(packet) ?: return
            pushPcm(pcm, pcm.size)
        }
    }

    private fun ensureOpusDecoder(): MediaCodec? {
        opusDecoder?.let { return it }
        return try {
            val format = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_OPUS, SAMPLE_RATE, 2).apply {
                setByteBuffer("csd-0", buildOpusHeadBuffer(SAMPLE_RATE, 2))
                setByteBuffer("csd-1", buildLongBuffer(PRE_SKIP_NS))
                setByteBuffer("csd-2", buildLongBuffer(SEEK_PRE_ROLL_NS))
            }
            val dec = MediaCodec.createDecoderByType(MediaFormat.MIMETYPE_AUDIO_OPUS)
            dec.configure(format, null, null, 0)
            dec.start()
            opusPtsUs = 0L
            opusDecoder = dec
            dec
        } catch (_: Throwable) {
            releaseOpusDecoder()
            null
        }
    }

    private fun decodeAndPushOpus(packet: ByteArray, offset: Int, length: Int) {
        val dec = ensureOpusDecoder() ?: return
        try {
            val inIdx = dec.dequeueInputBuffer(4000L)
            if (inIdx >= 0) {
                val inBuf = dec.getInputBuffer(inIdx) ?: return
                inBuf.clear()
                inBuf.put(packet, offset, length)
                dec.queueInputBuffer(inIdx, 0, length, opusPtsUs, 0)
                opusPtsUs += 20_000L
            }

            val info = MediaCodec.BufferInfo()
            while (true) {
                val outIdx = dec.dequeueOutputBuffer(info, 0L)
                if (outIdx < 0) break
                val outBuf = dec.getOutputBuffer(outIdx)
                if (outBuf != null && info.size > 0) {
                    outBuf.position(info.offset)
                    outBuf.limit(info.offset + info.size)
                    outBuf.order(ByteOrder.LITTLE_ENDIAN)
                    val shortCount = info.size / 2
                    val pcm = ShortArray(shortCount)
                    outBuf.asShortBuffer().get(pcm)
                    pushPcm(pcm, shortCount)
                }
                dec.releaseOutputBuffer(outIdx, false)
            }
        } catch (_: Throwable) {
            releaseOpusDecoder()
        }
    }

    private fun pushPcm(pcm: ShortArray, count: Int) {
        val targetShorts = ((SAMPLE_RATE * targetBufferMs.get()) / 1000) * 2
        val maxShorts = (capacityShorts - 8192)
            .coerceAtMost(maxOf((targetShorts * 2.5).toInt(), targetShorts + SAMPLE_RATE / 2))

        synchronized(lock) {
            if (available + count > maxShorts) {
                val drop = ((available + count) - (targetShorts + 960)) and 1.inv()
                if (drop in 1 until available) {
                    readPos = (readPos + drop) % capacityShorts
                    available -= drop
                } else if (drop >= available) {
                    readPos = writePos
                    available = 0
                }
            }
            val writable = count.coerceAtMost(capacityShorts - available)
            for (i in 0 until writable) {
                ring[writePos] = pcm[i]
                writePos = (writePos + 1) % capacityShorts
            }
            available += writable
            if (!primed && available >= targetShorts) {
                primed = true
            }
        }
    }

    private fun releaseOpusDecoder() {
        val dec = opusDecoder ?: return
        opusDecoder = null
        try { dec.stop() } catch (_: Throwable) {}
        try { dec.release() } catch (_: Throwable) {}
    }

    fun stop() {
        if (!running.compareAndSet(true, false)) return
        try { playThread?.interrupt() } catch (_: Throwable) {}
        try { playThread?.join(500) } catch (_: Throwable) {}
        playThread = null
        try { audioTrack?.stop() } catch (_: Throwable) {}
        try { audioTrack?.release() } catch (_: Throwable) {}
        audioTrack = null
        releaseOpusDecoder()
    }

    companion object {
        const val SAMPLE_RATE = 48000
        // 10 ms stereo chunk = 480 frames * 2 channels = 960 shorts
        private const val CHUNK_SHORTS = 960
        private const val PRE_SKIP_NS = 0L
        private const val SEEK_PRE_ROLL_NS = 80_000_000L

        private fun buildOpusHeadBuffer(sampleRate: Int, channels: Int): ByteBuffer {
            val buf = ByteBuffer.allocate(19).order(ByteOrder.LITTLE_ENDIAN)
            buf.put("OpusHead".toByteArray(Charsets.US_ASCII))
            buf.put(1.toByte()) // version
            buf.put(channels.toByte())
            buf.putShort(0.toShort()) // pre-skip
            buf.putInt(sampleRate)
            buf.putShort(0.toShort()) // output gain
            buf.put(0.toByte()) // channel mapping family
            buf.flip()
            return buf
        }

        private fun buildLongBuffer(value: Long): ByteBuffer {
            val buf = ByteBuffer.allocate(8).order(ByteOrder.LITTLE_ENDIAN)
            buf.putLong(value)
            buf.flip()
            return buf
        }
    }
}
