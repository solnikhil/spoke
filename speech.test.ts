import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DeepgramTranscript } from './deepgram.ts';
import type { SpeechResultEventLike } from './deepgram.ts';

const eq = assert.equal;
const deep = assert.deepEqual;
const ok = assert.ok;

function parse(parser: DeepgramTranscript, raw: string): SpeechResultEventLike | null {
  return parser.handle(JSON.parse(raw) as unknown);
}

function flux(event: string, turn: number, transcript: string): string {
  return JSON.stringify({
    type: 'TurnInfo',
    request_id: '01JQ8Z3M6Y8QK3Q3Q3Q3Q3Q3Q3',
    sequence_id: 4,
    event,
    turn_index: turn,
    audio_window_start: 0.0,
    audio_window_end: 0.8,
    transcript,
    words: transcript
      ? transcript.split(' ').map((word, index) => ({ word, start: index * 0.2, end: index * 0.2 + 0.18, confidence: 0.99 }))
      : [],
    end_of_turn_confidence: event === 'EndOfTurn' || event === 'EagerEndOfTurn' ? 0.87 : 0.0,
  });
}

function nova(transcript: string, isFinal: boolean, speechFinal = false): string {
  const word = transcript.split(' ').pop();
  return JSON.stringify({
    type: 'Results',
    channel_index: [0, 1],
    duration: 1.12,
    start: 0.0,
    is_final: isFinal,
    speech_final: speechFinal,
    channel: {
      alternatives: [
        {
          transcript,
          confidence: 0.98,
          words: transcript ? [{ word, start: 0.08, end: 1.0, confidence: 0.99, punctuated_word: word }] : [],
        },
      ],
    },
    metadata: {
      request_id: '01JQ8Z3M6Y8QK3Q3Q3Q3Q3Q3Q3',
      model_info: { name: 'nova-3', version: '1', arch: 'base' },
      model_uuid: '00000000-0000-0000-0000-000000000000',
    },
  });
}

function consume(events: (SpeechResultEventLike | null)[]) {
  const finalized = new Set<number>();
  const finals: string[] = [];
  const drafts: string[] = [];
  let lastIndex = -1;
  for (const event of events) {
    if (!event) continue;
    ok(event.resultIndex >= lastIndex, 'resultIndex must not move backwards');
    lastIndex = event.resultIndex;
    let interim = '';
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      const result = event.results[i];
      if (!result) continue;
      const text = result[0]?.transcript ?? '';
      if (result.isFinal) {
        if (finalized.has(i)) continue;
        finalized.add(i);
        const clean = text.replace(/\s+/g, ' ').trim();
        if (clean) finals.push(clean);
      } else {
        interim += text;
      }
    }
    drafts.push(interim.replace(/\s+/g, ' ').trim());
  }
  return { finals, drafts };
}

test('flux commits only EndOfTurn and maps results to advancing indices', () => {
  const parser = new DeepgramTranscript();
  const events: (SpeechResultEventLike | null)[] = [];
  events.push(parse(parser, flux('StartOfTurn', 0, '')));
  const first = parse(parser, flux('Update', 0, 'add'));
  eq(first?.resultIndex, 0);
  eq(first?.results.length, 1);
  eq(first?.results[0].isFinal, false);
  eq(first?.results[0][0].transcript, 'add');
  events.push(first);
  const second = parse(parser, flux('Update', 0, 'add a booking'));
  eq(second?.resultIndex, 0);
  eq(second?.results[0][0].transcript, 'add a booking');
  eq(second?.results[0].isFinal, false);
  events.push(second);
  const eager = parse(parser, flux('EagerEndOfTurn', 0, 'add a booking reminder'));
  eq(eager?.resultIndex, 0);
  eq(eager?.results[0].isFinal, false);
  eq(eager?.results[0][0].transcript, 'add a booking reminder');
  events.push(eager);
  const resumed = parse(parser, flux('TurnResumed', 0, 'add a booking reminder for'));
  eq(resumed?.resultIndex, 0);
  eq(resumed?.results[0].isFinal, false);
  eq(resumed?.results[0][0].transcript, 'add a booking reminder for');
  events.push(resumed);
  const grown = parse(parser, flux('Update', 0, 'add a booking reminder for students'));
  eq(grown?.resultIndex, 0);
  eq(grown?.results[0].isFinal, false);
  events.push(grown);
  const finalTurn = parse(parser, flux('EndOfTurn', 0, 'add a booking reminder for students'));
  eq(finalTurn?.resultIndex, 0);
  eq(finalTurn?.results[0].isFinal, true);
  eq(finalTurn?.results[0][0].transcript, 'add a booking reminder for students');
  events.push(finalTurn);
  eq(parse(parser, flux('EndOfTurn', 0, 'add a booking reminder for students')), null);
  eq(parse(parser, flux('Update', 0, 'stale late update')), null);
  eq(parse(parser, flux('StartOfTurn', 1, '')), null);
  const next = parse(parser, flux('Update', 1, 'and send the confirmation'));
  eq(next?.resultIndex, 1);
  eq(next?.results.length, 2);
  eq(next?.results[0].isFinal, true);
  eq(next?.results[0][0].transcript, 'add a booking reminder for students');
  eq(next?.results[1].isFinal, false);
  eq(next?.results[1][0].transcript, 'and send the confirmation');
  events.push(next);
  events.push(parse(parser, flux('EagerEndOfTurn', 1, 'and send the confirmation')));
  const finalNext = parse(parser, flux('EndOfTurn', 1, 'and send the confirmation'));
  eq(finalNext?.resultIndex, 1);
  eq(finalNext?.results[1].isFinal, true);
  events.push(finalNext);
  const result = consume(events);
  deep(result.finals, ['add a booking reminder for students', 'and send the confirmation']);
  deep(result.drafts, [
    'add',
    'add a booking',
    'add a booking reminder',
    'add a booking reminder for',
    'add a booking reminder for students',
    '',
    'and send the confirmation',
    'and send the confirmation',
    '',
  ]);
});

test('flux resumption after eager end never commits the eager prediction', () => {
  const parser = new DeepgramTranscript();
  const events: (SpeechResultEventLike | null)[] = [];
  events.push(parse(parser, flux('StartOfTurn', 0, '')));
  events.push(parse(parser, flux('Update', 0, 'book')));
  const eager = parse(parser, flux('EagerEndOfTurn', 0, 'book a table'));
  eq(eager?.results[0].isFinal, false);
  events.push(eager);
  const resumed = parse(parser, flux('TurnResumed', 0, 'book a table for'));
  eq(resumed?.resultIndex, 0);
  eq(resumed?.results[0].isFinal, false);
  eq(resumed?.results[0][0].transcript, 'book a table for');
  events.push(resumed);
  events.push(parse(parser, flux('Update', 0, 'book a table for four')));
  const final = parse(parser, flux('EndOfTurn', 0, 'book a table for four'));
  eq(final?.results.length, 1);
  eq(final?.results[0].isFinal, true);
  events.push(final);
  eq(parse(parser, flux('TurnResumed', 0, 'late resume')), null);
  deep(consume(events).finals, ['book a table for four']);
});

test('flux ignores an empty EndOfTurn without creating a final result', () => {
  const parser = new DeepgramTranscript();
  const update = parse(parser, flux('Update', 0, 'hello'));
  eq(update?.resultIndex, 0);
  const empty = parse(parser, flux('EndOfTurn', 0, ''));
  eq(empty?.resultIndex, 0);
  eq(empty?.results[0].isFinal, false);
  eq(empty?.results[0][0].transcript, '');
  eq(parse(parser, flux('EndOfTurn', 0, 'late duplicate')), null);
  const next = parse(parser, flux('Update', 1, 'next thought'));
  eq(next?.resultIndex, 1);
  eq(next?.results[1].isFinal, false);
  deep(consume([update, empty, next]).finals, []);
});

test('nova-3 commits is_final results and replaces interim text in place', () => {
  const parser = new DeepgramTranscript();
  const events: (SpeechResultEventLike | null)[] = [];
  eq(parse(parser, JSON.stringify({ type: 'Metadata', request_id: 'r', channels: 1 })), null);
  eq(parse(parser, JSON.stringify({ type: 'SpeechStarted', channel_index: [0, 1], timestamp: 0.08 })), null);
  const interim1 = parse(parser, nova('add a', false));
  eq(interim1?.resultIndex, 0);
  eq(interim1?.results[0].isFinal, false);
  eq(interim1?.results[0][0].transcript, 'add a');
  events.push(interim1);
  const interim2 = parse(parser, nova('add a booking reminder', false));
  eq(interim2?.resultIndex, 0);
  eq(interim2?.results[0].isFinal, false);
  eq(interim2?.results[0][0].transcript, 'add a booking reminder');
  events.push(interim2);
  const final1 = parse(parser, nova('add a booking reminder.', true, false));
  eq(final1?.resultIndex, 0);
  eq(final1?.results[0].isFinal, true);
  eq(final1?.results[0][0].transcript, 'add a booking reminder.');
  events.push(final1);
  eq(parse(parser, JSON.stringify({ type: 'UtteranceEnd', channel_index: [0, 1], last_word_end: 1.2 })), null);
  const interim3 = parse(parser, nova('for students', false));
  eq(interim3?.resultIndex, 1);
  eq(interim3?.results.length, 2);
  eq(interim3?.results[0].isFinal, true);
  eq(interim3?.results[0][0].transcript, 'add a booking reminder.');
  eq(interim3?.results[1].isFinal, false);
  eq(interim3?.results[1][0].transcript, 'for students');
  events.push(interim3);
  const final2 = parse(parser, nova('for students.', true, true));
  eq(final2?.resultIndex, 1);
  eq(final2?.results[1].isFinal, true);
  eq(final2?.results[1][0].transcript, 'for students.');
  events.push(final2);
  eq(parse(parser, nova('', true, true)), null);
  eq(parse(parser, nova('', false)), null);
  const result = consume(events);
  deep(result.finals, ['add a booking reminder.', 'for students.']);
  deep(result.drafts, ['add a', 'add a booking reminder', '', 'for students', '']);
});

test('nova-3 clears an interim draft without finalizing it', () => {
  const parser = new DeepgramTranscript();
  const first = parse(parser, nova('um', false));
  eq(first?.resultIndex, 0);
  const cleared = parse(parser, nova('', false));
  eq(cleared?.resultIndex, 0);
  eq(cleared?.results[0].isFinal, false);
  eq(cleared?.results[0][0].transcript, '');
  const final = parse(parser, nova('hello', true, true));
  eq(final?.resultIndex, 0);
  eq(final?.results[0].isFinal, true);
  eq(final?.results[0][0].transcript, 'hello');
  const result = consume([first, cleared, final]);
  deep(result.finals, ['hello']);
  deep(result.drafts, ['um', '', '']);
});

test('parser ignores metadata, unknown events and malformed payloads', () => {
  const parser = new DeepgramTranscript();
  const ignored = [
    '{"type":"Metadata"}',
    '{"type":"UtteranceEnd","channel_index":[0,1],"last_word_end":1.2}',
    '{"type":"SpeechStarted","channel_index":[0,1],"timestamp":0.1}',
    '{"type":"KeepAlive"}',
    '{"type":"Connected","request_id":"r"}',
    '{"type":"Error","description":"bad audio"}',
    '{"type":"TurnInfo","event":"Unknown","turn_index":0,"transcript":"x"}',
    '{"type":"TurnInfo","event":"Update","turn_index":0}',
    '{"type":"Results","is_final":true}',
    '{"type":"Results","channel":{"alternatives":[]},"is_final":true}',
    '{}',
    '[]',
    'null',
    '"text"',
  ];
  for (const raw of ignored) eq(parse(parser, raw), null, raw);
  eq(parser.handle('not json'), null);
  eq(parser.handle(42), null);
});

test('reset clears turn state for a restarted recognition session', () => {
  const parser = new DeepgramTranscript();
  eq(parse(parser, flux('Update', 0, 'first'))?.resultIndex, 0);
  eq(parse(parser, flux('EndOfTurn', 0, 'first'))?.results[0].isFinal, true);
  parser.reset();
  const fresh = parse(parser, flux('Update', 0, 'second'));
  eq(fresh?.resultIndex, 0);
  eq(fresh?.results.length, 1);
  eq(fresh?.results[0].isFinal, false);
  eq(fresh?.results[0][0].transcript, 'second');
});

const posted: { buffer: ArrayBuffer; transfer: ArrayBuffer[] }[] = [];

class MockWorkletProcessor {
  port: { postMessage: (buffer: ArrayBuffer, transfer: ArrayBuffer[]) => void; close: () => void };
  constructor() {
    this.port = {
      postMessage: (buffer, transfer) => {
        posted.push({ buffer, transfer });
      },
      close: () => undefined,
    };
  }
}

type ProcessorCtor = new () => { process: (inputs: Float32Array[][]) => boolean };
let Registered: ProcessorCtor | undefined;
Object.assign(globalThis, {
  AudioWorkletProcessor: MockWorkletProcessor,
  registerProcessor: (name: string, ctor: ProcessorCtor) => {
    if (name === 'spoke-pcm') Registered = ctor;
  },
  sampleRate: 48000,
});
await import('./public/pcm.js');

function makeProcessor(rate: number) {
  ok(Registered, 'spoke-pcm processor must be registered');
  Object.assign(globalThis, { sampleRate: rate });
  posted.length = 0;
  return new Registered();
}

function frames(): Int16Array[] {
  return posted.map((entry) => {
    eq(entry.transfer.length, 1);
    eq(entry.transfer[0], entry.buffer);
    eq(entry.buffer.byteLength, 2560);
    return new Int16Array(entry.buffer);
  });
}

test('pcm worklet converts 48kHz mono to 16kHz int16 and batches 80ms frames', () => {
  const processor = makeProcessor(48000);
  const block = new Float32Array(128).fill(0.25);
  for (let i = 0; i < 390; i += 1) eq(processor.process([[block]]), true);
  const out = frames();
  eq(out.length, 13);
  for (const frame of out) {
    eq(frame.length, 1280);
    ok(frame.every((sample) => sample === 8192));
  }
});

test('pcm worklet downmixes stereo and clips to the int16 range', () => {
  const processor = makeProcessor(48000);
  const left = new Float32Array(128).fill(0.5);
  const right = new Float32Array(128).fill(0.25);
  for (let i = 0; i < 390; i += 1) processor.process([[left, right]]);
  const mixed = frames();
  eq(mixed.length, 13);
  ok(mixed.every((frame) => frame.every((sample) => sample === 12288)));
  const clipped = makeProcessor(16000);
  const high = new Float32Array(128);
  for (let i = 0; i < high.length; i += 1) high[i] = i % 2 === 0 ? 2 : -2;
  for (let i = 0; i < 11; i += 1) clipped.process([[high]]);
  const out = frames();
  eq(out.length, 1);
  eq(out[0][0], 32767);
  eq(out[0][1], -32768);
  eq(out[0][2], 32767);
  eq(out[0][3], -32768);
});

test('pcm worklet handles fractional 44.1kHz conversion and empty inputs', () => {
  const processor = makeProcessor(44100);
  eq(processor.process([]), true);
  eq(processor.process([[]]), true);
  eq(posted.length, 0);
  const block = new Float32Array(128).fill(0.5);
  for (let i = 0; i < 345; i += 1) processor.process([[block]]);
  const out = frames();
  eq(out.length, 12);
  ok(out.every((frame) => frame.every((sample) => sample === 16384)));
});
