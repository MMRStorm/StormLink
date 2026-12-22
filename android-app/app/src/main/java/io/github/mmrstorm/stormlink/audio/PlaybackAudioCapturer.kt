package io.github.mmrstorm.stormlink.audio

import android.annotation.SuppressLint
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.projection.MediaProjection
import android.os.Process
import java.util.concurrent.atomic.AtomicBoolean

class PlaybackAudioCapturer(
    private val mediaProjection: MediaProjection,
    private val preferOpus: Boolean = true,
    private val onEncodedPacket: (ByteArray) -> Unit
) {
    private val running = AtomicBoolean(false)
    private val paused = AtomicBoolean(false)
    private var audioRecord: AudioRecord? = null
    private var workerThread: Thread? = null
    private val adpcmEncoder = ImaAdpcmEncoder(SAMPLE_RATE)
    private val opusEncoder = OpusAudioEncoder(SAMPLE_RATE, 128000)

    fun setPaused(isPaused: Boolean) {
        paused.set(isPaused)
    }

    @SuppressLint("MissingPermission")
    fun start() {
        if (!running.compareAndSet(false, true)) return
        adpcmEncoder.reset()
        var usingOpus = preferOpus && opusEncoder.start()

        val captureConfig = AudioPlaybackCaptureConfiguration.Builder(mediaProjection)
            .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
            .addMatchingUsage(AudioAttributes.USAGE_GAME)
            .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
            .build()

        val format = AudioFormat.Builder()
            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
            .setSampleRate(SAMPLE_RATE)
            .setChannelMask(AudioFormat.CHANNEL_IN_STEREO)
            .build()

        val minBuf = AudioRecord.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_STEREO,
            AudioFormat.ENCODING_PCM_16BIT
        ).coerceAtLeast(FRAME_SHORTS * 2 * 4)

        val record = AudioRecord.Builder()
            .setAudioFormat(format)
            .setBufferSizeInBytes(minBuf * 4)
            .setAudioPlaybackCaptureConfig(captureConfig)
            .build()

        audioRecord = record
        record.startRecording()

        workerThread = Thread({
            Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO)
            val pcmBuffer = ShortArray(FRAME_SHORTS)
            while (running.get()) {
                var offset = 0
                while (offset < FRAME_SHORTS && running.get()) {
                    val read = record.read(pcmBuffer, offset, FRAME_SHORTS - offset)
                    if (read <= 0) break
                    offset += read
                }
                if (offset == FRAME_SHORTS && running.get() && !paused.get()) {
                    if (usingOpus) {
                        val ok = opusEncoder.encodeFrame(pcmBuffer, FRAME_SHORTS, onEncodedPacket)
                        if (!ok) {
                            usingOpus = false
                            opusEncoder.stop()
                            adpcmEncoder.reset()
                        }
                    }
                    if (!usingOpus) {
                        val packet = adpcmEncoder.encodeStereoPacket(pcmBuffer, FRAME_SHORTS)
                        if (packet.isNotEmpty()) {
                            onEncodedPacket(packet)
                        }
                    }
                }
            }
        }, "StormLink-AudioCapture").also { it.start() }
    }

    fun stop() {
        if (!running.compareAndSet(true, false)) return
        try {
            audioRecord?.stop()
        } catch (_: Throwable) {
        }
        try {
            workerThread?.join(500)
        } catch (_: Throwable) {
        }
        workerThread = null
        opusEncoder.stop()
        try {
            audioRecord?.release()
        } catch (_: Throwable) {
        }
        audioRecord = null
    }

    companion object {
        const val SAMPLE_RATE = 48000
        // 20 ms at 48 kHz stereo = 960 samples/ch * 2 channels = 1920 shorts
        const val FRAME_SHORTS = 1920
    }
}
