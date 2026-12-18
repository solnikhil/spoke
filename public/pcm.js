const TARGET_RATE = 16000;
const FRAME_SAMPLES = 1280;

class SpokePcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    const sourceRate = typeof sampleRate === 'number' && sampleRate > 0 ? sampleRate : 48000;
    this.ratio = sourceRate / TARGET_RATE;
    this.pending = new Float32Array(0);
    this.pos = 0;
    this.frame = new Int16Array(FRAME_SAMPLES);
    this.filled = 0;
    this.port.onmessage = ({ data }) => {
      if (data !== 'flush') return;
      if (this.filled) {
        const out = this.frame.slice();
        out.fill(0, this.filled);
        this.port.postMessage(out.buffer, [out.buffer]);
        this.filled = 0;
      }
      this.port.postMessage('flushed');
    };
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0 || !input[0] || input[0].length === 0) return true;
    const length = input[0].length;
    let mono = input[0];
    if (input.length > 1) {
      mono = new Float32Array(length);
      for (let c = 0; c < input.length; c += 1) {
        const channel = input[c];
        for (let i = 0; i < length; i += 1) mono[i] += channel[i] / input.length;
      }
    }

    const merged = new Float32Array(this.pending.length + length);
    merged.set(this.pending);
    merged.set(mono, this.pending.length);

    let pos = this.pos;
    while (Math.floor(pos) + 1 < merged.length) {
      const index = Math.floor(pos);
      const fraction = pos - index;
      const sample = merged[index] + (merged[index + 1] - merged[index]) * fraction;
      const value =
        sample <= -1
          ? -32768
          : sample >= 1
            ? 32767
            : Math.round(sample < 0 ? sample * 32768 : sample * 32767);
      this.frame[this.filled] = value;
      this.filled += 1;
      if (this.filled === FRAME_SAMPLES) {
        const out = new Int16Array(this.frame);
        this.port.postMessage(out.buffer, [out.buffer]);
        this.filled = 0;
      }
      pos += this.ratio;
    }

    const keep = Math.min(merged.length, Math.max(0, Math.floor(pos)));
    this.pending = merged.slice(keep);
    this.pos = pos - keep;
    return true;
  }
}

registerProcessor('spoke-pcm', SpokePcmProcessor);
