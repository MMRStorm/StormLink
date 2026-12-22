"use strict";

// Captures stereo float32 system audio (WASAPI loopback via getDisplayMedia)
// and emits 20 ms chunks (960 frames at 48 kHz) to the renderer for Opus/ADPCM encoding.
class StormPcCaptureProcessor extends AudioWorkletProcessor {
    constructor() {
        super();
        this.frameSize = 960; // 20 ms at 48 kHz
        this.bufL = new Float32Array(this.frameSize);
        this.bufR = new Float32Array(this.frameSize);
        this.offset = 0;
    }

    process(inputs) {
        const input = inputs[0];
        if (!input || input.length === 0) return true;
        const inL = input[0];
        const inR = input[1] || input[0];
        if (!inL) return true;

        for (let i = 0; i < inL.length; i++) {
            this.bufL[this.offset] = inL[i];
            this.bufR[this.offset] = inR[i];
            this.offset += 1;
            if (this.offset >= this.frameSize) {
                const outL = this.bufL;
                const outR = this.bufR;
                this.bufL = new Float32Array(this.frameSize);
                this.bufR = new Float32Array(this.frameSize);
                this.offset = 0;
                this.port.postMessage({ type: "capture", left: outL, right: outR }, [outL.buffer, outR.buffer]);
            }
        }
        return true;
    }
}

registerProcessor("storm-pc-capture-processor", StormPcCaptureProcessor);
