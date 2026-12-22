"use strict";

// Stereo ring-buffer AudioWorkletProcessor with configurable anti-dropout jitter buffer,
// soft crossfade trimming, and exponential decay on underrun.
class YtmJitterAudioProcessor extends AudioWorkletProcessor {
    constructor() {
        super();
        // 48000 * 3s = 144000 stereo frames capacity
        this.sampleRateHz = typeof sampleRate === "number" && sampleRate > 0 ? sampleRate : 48000;
        this.capacity = Math.round(this.sampleRateHz * 3);
        this.targetBufferMs = 250;
        this.targetBuffer = 0;
        this.maxBuffer = 0;
        this._recomputeThresholds();

        this.leftRing = new Float32Array(this.capacity);
        this.rightRing = new Float32Array(this.capacity);
        this.readPos = 0;
        this.writePos = 0;
        this.available = 0;
        this.primed = false;
        this.inUnderrun = false;
        this.underruns = 0;
        this.blocksSinceStats = 0;
        this.lastL = 0;
        this.lastR = 0;

        this.port.onmessage = (event) => {
            const msg = event.data;
            if (!msg) return;
            if (msg.type === "reset") {
                this.readPos = 0;
                this.writePos = 0;
                this.available = 0;
                this.primed = false;
                this.inUnderrun = false;
                this.underruns = 0;
                this.blocksSinceStats = 0;
                this.lastL = 0;
                this.lastR = 0;
                return;
            }
            if (msg.type === "config") {
                const nextMs = Number(msg.targetBufferMs);
                if (Number.isFinite(nextMs)) {
                    this.targetBufferMs = Math.max(60, Math.min(1000, Math.round(nextMs)));
                    this._recomputeThresholds();
                    if (!this.primed && this.available >= this.targetBuffer) {
                        this.primed = true;
                    }
                }
                return;
            }
            if (msg.type === "pcm" && msg.left && msg.right) {
                this.push(msg.left, msg.right);
            }
        };
    }

    _recomputeThresholds() {
        this.targetBuffer = Math.round((this.sampleRateHz * this.targetBufferMs) / 1000);
        const headroom = Math.round(this.sampleRateHz * 0.25);
        this.maxBuffer = Math.min(
            this.capacity - 4096,
            Math.max(Math.round(this.targetBuffer * 2.5), this.targetBuffer + headroom)
        );
    }

    push(left, right) {
        const n = Math.min(left.length, right.length);
        // Trim oldest frames softly with a short crossfade if buffer drifted above maxBuffer
        if (this.available + n > this.maxBuffer) {
            const trimGoal = this.targetBuffer + 480;
            const drop = (this.available + n) - trimGoal;
            if (drop > 0 && drop < this.available) {
                const prevL = this.leftRing[this.readPos];
                const prevR = this.rightRing[this.readPos];
                this.readPos = (this.readPos + drop) % this.capacity;
                this.available -= drop;
                const fadeLen = Math.min(64, this.available);
                for (let i = 0; i < fadeLen; i++) {
                    const idx = (this.readPos + i) % this.capacity;
                    const t = (i + 1) / fadeLen;
                    this.leftRing[idx] = prevL * (1 - t) + this.leftRing[idx] * t;
                    this.rightRing[idx] = prevR * (1 - t) + this.rightRing[idx] * t;
                }
            } else if (drop >= this.available) {
                this.readPos = this.writePos;
                this.available = 0;
            }
        }

        const space = this.capacity - this.available;
        const toWrite = Math.min(n, space);
        for (let i = 0; i < toWrite; i++) {
            this.leftRing[this.writePos] = left[i];
            this.rightRing[this.writePos] = right[i];
            this.writePos = (this.writePos + 1) % this.capacity;
        }
        this.available += toWrite;
        if (!this.primed && this.available >= this.targetBuffer) {
            this.primed = true;
            this.inUnderrun = false;
        }
    }

    process(_, outputs) {
        const output = outputs[0];
        if (!output || output.length === 0) return true;
        const outL = output[0];
        const outR = output[1] || output[0];
        const frames = outL.length;

        if (!this.primed || this.available < frames) {
            if (this.primed && !this.inUnderrun) {
                this.underruns += 1;
                this.inUnderrun = true;
            }
            // Soft exponential decay to avoid audible clicks on underrun
            for (let i = 0; i < frames; i++) {
                this.lastL *= 0.92;
                this.lastR *= 0.92;
                outL[i] = this.lastL;
                if (outR !== outL) outR[i] = this.lastR;
            }
            if (this.available === 0) this.primed = false;
        } else {
            this.inUnderrun = false;
            for (let i = 0; i < frames; i++) {
                const l = this.leftRing[this.readPos];
                const r = this.rightRing[this.readPos];
                this.readPos = (this.readPos + 1) % this.capacity;
                outL[i] = l;
                if (outR !== outL) outR[i] = r;
                this.lastL = l;
                this.lastR = r;
            }
            this.available -= frames;
        }

        this.blocksSinceStats += 1;
        // ~400 blocks of 128 frames ≈ 1.07 s at 48 kHz
        if (this.blocksSinceStats >= 400) {
            this.blocksSinceStats = 0;
            const bufferedMs = Math.round((this.available * 1000) / this.sampleRateHz);
            this.port.postMessage({
                type: "stats",
                bufferedMs,
                targetMs: this.targetBufferMs,
                underruns: this.underruns
            });
        }
        return true;
    }
}

registerProcessor("ytm-jitter-audio-processor", YtmJitterAudioProcessor);
