import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export const SAMPLE_RATE = 16000;
export const FRAME_MS = 80;
export const FRAME_SAMPLES = 1280;
export const FRAME_BYTES = FRAME_SAMPLES * 2;
export const BYTES_PER_MS = FRAME_BYTES / FRAME_MS;

function readSample(data, position, formatTag, bits) {
  if (formatTag === 3) {
    if (bits !== 32) throw new Error(`Unsupported float WAV bit depth: ${bits}`);
    return data.readFloatLE(position);
  }
  if (bits === 8) return (data[position] - 128) / 128;
  if (bits === 16) return data.readInt16LE(position) / 32768;
  if (bits === 24) {
    const value = data[position] | (data[position + 1] << 8) | (data[position + 2] << 16);
    return (value & 0x800000 ? value - 0x1000000 : value) / 8388608;
  }
  if (bits === 32) return data.readInt32LE(position) / 2147483648;
  throw new Error(`Unsupported PCM WAV bit depth: ${bits}`);
}

function sampleToInt16(value) {
  if (!Number.isFinite(value)) return 0;
  if (value >= 1) return 32767;
  if (value <= -1) return -32768;
  return Math.round(value * 32767);
}

export function decodeWav(buffer) {
  if (!Buffer.isBuffer(buffer)) throw new Error('WAV input must be a Buffer');
  if (buffer.length < 12 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('Not a RIFF/WAVE file');
  }
  let format = null;
  let data = null;
  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const body = offset + 8;
    const end = Math.min(buffer.length, body + size);
    if (id === 'fmt ') {
      if (body + 16 > buffer.length) throw new Error('WAV format chunk is truncated');
      let formatTag = buffer.readUInt16LE(body);
      const channels = buffer.readUInt16LE(body + 2);
      const sampleRate = buffer.readUInt32LE(body + 4);
      const blockAlign = buffer.readUInt16LE(body + 12);
      const bits = buffer.readUInt16LE(body + 14);
      if (formatTag === 0xfffe && size >= 40 && body + 26 <= buffer.length) formatTag = buffer.readUInt16LE(body + 24);
      format = { formatTag, channels, sampleRate, blockAlign, bits };
    } else if (id === 'data') {
      data = buffer.subarray(body, end);
    }
    offset = body + size + (size % 2);
  }
  if (!format) throw new Error('WAV is missing a format chunk');
  if (!data) throw new Error('WAV is missing a data chunk');
  if (format.formatTag !== 1 && format.formatTag !== 3) throw new Error(`Unsupported WAV format tag: ${format.formatTag}`);
  if (!Number.isInteger(format.channels) || format.channels < 1) throw new Error('WAV has an invalid channel count');
  if (!Number.isInteger(format.sampleRate) || format.sampleRate < 1) throw new Error('WAV has an invalid sample rate');
  if (!Number.isInteger(format.bits) || format.bits < 8) throw new Error('WAV has an invalid bit depth');
  const bytesPerSample = Math.ceil(format.bits / 8);
  const blockAlign = format.blockAlign || bytesPerSample * format.channels;
  if (blockAlign < bytesPerSample * format.channels) throw new Error('WAV has an invalid block alignment');
  const frameCount = Math.floor(data.length / blockAlign);
  if (frameCount < 1) throw new Error('WAV contains no audio samples');

  let pcm;
  if (format.formatTag === 1 && format.bits === 16 && format.channels === 1 && format.sampleRate === SAMPLE_RATE) {
    pcm = Buffer.from(data.subarray(0, frameCount * 2));
  } else {
    const mono = new Float32Array(frameCount);
    for (let frame = 0; frame < frameCount; frame++) {
      let sum = 0;
      const base = frame * blockAlign;
      for (let channel = 0; channel < format.channels; channel++) {
        sum += readSample(data, base + channel * bytesPerSample, format.formatTag, format.bits);
      }
      mono[frame] = sum / format.channels;
    }
    let resampled = mono;
    if (format.sampleRate !== SAMPLE_RATE) {
      const length = Math.max(1, Math.round((mono.length * SAMPLE_RATE) / format.sampleRate));
      resampled = new Float32Array(length);
      const ratio = format.sampleRate / SAMPLE_RATE;
      for (let index = 0; index < length; index++) {
        const source = index * ratio;
        const left = Math.min(mono.length - 1, Math.floor(source));
        const right = Math.min(mono.length - 1, left + 1);
        const fraction = source - left;
        resampled[index] = mono[left] * (1 - fraction) + mono[right] * fraction;
      }
    }
    pcm = Buffer.alloc(resampled.length * 2);
    for (let index = 0; index < resampled.length; index++) pcm.writeInt16LE(sampleToInt16(resampled[index]), index * 2);
  }
  return {
    pcm,
    sampleCount: pcm.length / 2,
    durationMs: (pcm.length / 2 / SAMPLE_RATE) * 1000,
    source: {
      sampleRate: format.sampleRate,
      channels: format.channels,
      bitsPerSample: format.bits,
      formatTag: format.formatTag,
      frames: frameCount,
    },
  };
}

export function encodeWavPcm16(pcm, sampleRate = SAMPLE_RATE, channels = 1) {
  if (!Buffer.isBuffer(pcm) || pcm.length % 2 !== 0) throw new Error('PCM must be 16-bit little-endian bytes');
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * channels * 2, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

export async function readWav(filePath) {
  return decodeWav(await readFile(filePath));
}

function seedToInt(text) {
  return createHash('sha256').update(text).digest().readUInt32LE(0) || 1;
}

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussianSource(seed) {
  const uniform = mulberry32(seedToInt(seed));
  let spare = null;
  return () => {
    if (spare !== null) {
      const value = spare;
      spare = null;
      return value;
    }
    let first = 0;
    let second = 0;
    while (first <= Number.EPSILON) first = uniform();
    second = uniform();
    const radius = Math.sqrt(-2 * Math.log(first));
    const angle = 2 * Math.PI * second;
    spare = radius * Math.sin(angle);
    return radius * Math.cos(angle);
  };
}

function activeSpeechRms(samples, audioSamples) {
  const frameRms = [];
  let peak = 0;
  for (let start = 0; start < audioSamples; start += FRAME_SAMPLES) {
    const end = Math.min(audioSamples, start + FRAME_SAMPLES);
    let sum = 0;
    for (let index = start; index < end; index++) sum += samples[index] * samples[index];
    const rms = Math.sqrt(sum / Math.max(1, end - start));
    frameRms.push(rms);
    if (rms > peak) peak = rms;
  }
  const threshold = Math.max(peak * 0.1, 0.0005);
  const active = frameRms.filter((rms) => rms >= threshold);
  if (active.length > 0) return Math.sqrt(active.reduce((sum, rms) => sum + rms * rms, 0) / active.length);
  let total = 0;
  for (let index = 0; index < audioSamples; index++) total += samples[index] * samples[index];
  return Math.sqrt(total / Math.max(1, audioSamples));
}

export function buildFrames(pcmBuffer, condition, seedText, trailingSilenceMs = 1600) {
  if (!Buffer.isBuffer(pcmBuffer) || pcmBuffer.length < 2 || pcmBuffer.length % 2 !== 0) {
    throw new Error('PCM must contain complete 16-bit samples');
  }
  const audioFrames = Math.ceil(pcmBuffer.length / FRAME_BYTES);
  const audioSamples = audioFrames * FRAME_SAMPLES;
  const silenceFrames = Math.max(0, Math.ceil(trailingSilenceMs / FRAME_MS));
  const totalSamples = audioSamples + silenceFrames * FRAME_SAMPLES;
  const samples = new Float32Array(totalSamples);
  const sourceSamples = pcmBuffer.length / 2;
  for (let index = 0; index < sourceSamples; index++) samples[index] = pcmBuffer.readInt16LE(index * 2) / 32768;

  let noise = null;
  const snrDb = condition?.snrDb;
  if (snrDb !== null && snrDb !== undefined) {
    if (!Number.isFinite(snrDb)) throw new Error('Noise SNR must be a finite number');
    const speechRms = activeSpeechRms(samples, audioSamples);
    if (!(speechRms > 0)) throw new Error('Cannot mix noise into silent audio');
    const noiseRms = speechRms / 10 ** (snrDb / 20);
    const gaussian = gaussianSource(seedText);
    for (let index = 0; index < totalSamples; index++) samples[index] += gaussian() * noiseRms;
    noise = { snrDb, speechRms, noiseRms };
  }

  const frames = [];
  for (let frame = 0; frame < audioFrames + silenceFrames; frame++) {
    const buffer = Buffer.alloc(FRAME_BYTES);
    const base = frame * FRAME_SAMPLES;
    for (let offset = 0; offset < FRAME_SAMPLES; offset++) buffer.writeInt16LE(sampleToInt16(samples[base + offset]), offset * 2);
    frames.push(buffer);
  }
  return { frames, audioFrames, silenceFrames, noise };
}
