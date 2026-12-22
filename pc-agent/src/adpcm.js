"use strict";

// Self-contained stereo IMA-ADPCM codec (20-byte header + 1 byte per stereo sample pair).
// Packet layout (Big-Endian):
//   0..3   seq (uint32)
//   4..7   sampleRate (uint32)
//   8..9   samplesPerChannel (uint16)
//   10     channels (uint8, 2)
//   11     flags (uint8, 0)
//   12..13 predL (int16)
//   14     indexL (uint8)
//   15     reserved (0)
//   16..17 predR (int16)
//   18     indexR (uint8)
//   19     reserved (0)
//   20..   packed nibbles: low 4 bits = L, high 4 bits = R

const HEADER_BYTES = 20;
const CODEC_ADPCM = 0;
const CODEC_OPUS = 1;

const INDEX_TABLE = new Int8Array([
    -1, -1, -1, -1, 2, 4, 6, 8,
    -1, -1, -1, -1, 2, 4, 6, 8
]);

const STEP_TABLE = new Int16Array([
    7, 8, 9, 10, 11, 12, 13, 14, 16, 17,
    19, 21, 23, 25, 28, 31, 34, 37, 41, 45,
    50, 55, 60, 66, 73, 80, 88, 97, 107, 118,
    130, 143, 157, 173, 190, 209, 230, 253, 279, 307,
    337, 371, 408, 449, 494, 544, 598, 658, 724, 796,
    876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066,
    2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358,
    5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899,
    15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767
]);

function clamp(v, min, max) {
    return v < min ? min : (v > max ? max : v);
}

function encodeSample(sample, state) {
    let step = STEP_TABLE[state.index];
    let diff = sample - state.predictor;
    let code = 0;

    if (diff < 0) {
        code = 8;
        diff = -diff;
    }

    let delta = step >> 3;
    if (diff >= step) {
        code |= 4;
        diff -= step;
        delta += step;
    }
    step >>= 1;
    if (diff >= step) {
        code |= 2;
        diff -= step;
        delta += step;
    }
    step >>= 1;
    if (diff >= step) {
        code |= 1;
        delta += step;
    }

    state.predictor = clamp(state.predictor + ((code & 8) ? -delta : delta), -32768, 32767);
    state.index = clamp(state.index + INDEX_TABLE[code], 0, 88);
    return code & 0x0F;
}

function decodeNibble(code, state) {
    const step = STEP_TABLE[state.index];
    let delta = step >> 3;
    if (code & 4) delta += step;
    if (code & 2) delta += step >> 1;
    if (code & 1) delta += step >> 2;

    state.predictor = clamp(state.predictor + ((code & 8) ? -delta : delta), -32768, 32767);
    state.index = clamp(state.index + INDEX_TABLE[code & 0x0F], 0, 88);
    return state.predictor;
}

function encodeStereoPacket(interleavedPcm16, seq, sampleRate = 48000, stateL = null, stateR = null) {
    const samplesPerChannel = Math.floor(interleavedPcm16.length / 2);
    const sL = stateL || { predictor: samplesPerChannel > 0 ? interleavedPcm16[0] : 0, index: 16 };
    const sR = stateR || { predictor: samplesPerChannel > 0 ? interleavedPcm16[1] : 0, index: 16 };
    const out = new Uint8Array(HEADER_BYTES + samplesPerChannel);
    const view = new DataView(out.buffer);

    view.setUint32(0, seq >>> 0, false);
    view.setUint32(4, sampleRate >>> 0, false);
    view.setUint16(8, samplesPerChannel, false);
    view.setUint8(10, 2);
    view.setUint8(11, 0);
    view.setInt16(12, sL.predictor, false);
    view.setUint8(14, sL.index);
    view.setUint8(15, 0);
    view.setInt16(16, sR.predictor, false);
    view.setUint8(18, sR.index);
    view.setUint8(19, 0);

    for (let i = 0; i < samplesPerChannel; i++) {
        const l = encodeSample(interleavedPcm16[i * 2], sL);
        const r = encodeSample(interleavedPcm16[i * 2 + 1], sR);
        out[HEADER_BYTES + i] = l | (r << 4);
    }

    return out;
}

function decodeStereoPacket(buffer) {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    if (bytes.byteLength < HEADER_BYTES) return null;

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const seq = view.getUint32(0, false);
    const sampleRate = view.getUint32(4, false);
    const samplesPerChannel = view.getUint16(8, false);
    const channels = view.getUint8(10);

    if (channels !== 2 || bytes.byteLength < HEADER_BYTES + samplesPerChannel) {
        return null;
    }

    const stateL = {
        predictor: view.getInt16(12, false),
        index: clamp(view.getUint8(14), 0, 88)
    };
    const stateR = {
        predictor: view.getInt16(16, false),
        index: clamp(view.getUint8(18), 0, 88)
    };

    const left = new Float32Array(samplesPerChannel);
    const right = new Float32Array(samplesPerChannel);

    for (let i = 0; i < samplesPerChannel; i++) {
        const packed = bytes[HEADER_BYTES + i];
        left[i] = decodeNibble(packed & 0x0F, stateL) / 32768;
        right[i] = decodeNibble((packed >> 4) & 0x0F, stateR) / 32768;
    }

    return { seq, sampleRate, samplesPerChannel, left, right };
}

function parseAudioPacketHeader(buffer) {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    if (bytes.byteLength < HEADER_BYTES) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return {
        seq: view.getUint32(0, false),
        sampleRate: view.getUint32(4, false),
        samplesPerChannel: view.getUint16(8, false),
        channels: view.getUint8(10),
        codec: view.getUint8(11),
        payloadOffset: HEADER_BYTES
    };
}

const exported = {
    HEADER_BYTES,
    CODEC_ADPCM,
    CODEC_OPUS,
    parseAudioPacketHeader,
    encodeStereoPacket,
    decodeStereoPacket
};

if (typeof module !== "undefined" && module.exports) {
    module.exports = exported;
} else if (typeof window !== "undefined") {
    window.StormAdpcm = exported;
    window.YtmAdpcm = exported;
}
