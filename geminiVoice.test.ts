import assert from 'node:assert/strict';
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, test } from 'node:test';
import { WebSocket as NodeWs, WebSocketServer } from 'ws';
import { DeepgramRecognition, DeepgramTranscript, SPEECH_MODELS, type DeepgramModel } from './deepgram.ts';
import {
  DEFAULT_GEMINI_LIVE_MODEL,
  DEFAULT_GEMINI_STT_MODEL,
  DEFAULT_GEMINI_VOICE,
  GEMINI_INPUT_MIME,
  GEMINI_OUTPUT_MIME,
  GEMINI_OUTPUT_RATE,
  GEMINI_WS_ENDPOINT,
  GeminiAudioPlayer,
  GeminiLiveTranscript,
  GeminiTranscript,
  MAX_CONTEXT_BYTES,
  MAX_CONTEXT_CHARS,
  boundContext,
  buildGeminiAudioMessage,
  buildGeminiContextMessage,
  buildGeminiLiveSetup,
  buildGeminiSttSetup,
  buildGeminiStreamEnd,
  decodeBase64,
  encodeBase64,
  geminiSocketUrl,
  resolveGeminiModels,
  type SpeechResultEventLike,
} from './geminiVoice.ts';
import { speechPlugin, type SpeechPluginOptions } from './speechServer.ts';

const eq = assert.equal;
const deep = assert.deepEqual;
const ok = assert.ok;

const TEST_GEMINI_KEY = 'synthetic-gemini-key-0001';
const TEST_DEEPGRAM_KEY = 'synthetic-deepgram-key-0002';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor<T>(check: () => T | undefined | null | false, label: string, timeout = 4000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() - started > timeout) throw new Error(`timed out waiting for ${label}`);
    await sleep(5);
  }
}

function pcmChunk(samples: number[]): Uint8Array {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  samples.forEach((sample, index) => view.setInt16(index * 2, sample, true));
  return bytes;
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

test('gemini model configuration uses verified defaults and accepts bounded overrides', () => {
  const defaults = resolveGeminiModels({});
  deep(defaults, { stt: DEFAULT_GEMINI_STT_MODEL, live: DEFAULT_GEMINI_LIVE_MODEL, voice: DEFAULT_GEMINI_VOICE });
  eq(defaults.stt, 'gemini-transcribe-live-1');
  eq(defaults.live, 'gemini-4-live');
  eq(defaults.voice, 'Zephyr');

  const custom = resolveGeminiModels({
    SPOKE_GEMINI_STT_MODEL: ' gemini-3.5-transcribe-live ',
    SPOKE_GEMINI_LIVE_MODEL: 'models/gemini-3.8-live',
    SPOKE_GEMINI_VOICE: 'Puck',
  });
  deep(custom, { stt: 'gemini-3.5-transcribe-live', live: 'gemini-3.8-live', voice: 'Puck' });

  const rejected = resolveGeminiModels({
    SPOKE_GEMINI_STT_MODEL: 'gemini-transcribe-live-1?key=leak',
    SPOKE_GEMINI_LIVE_MODEL: 'models/../evil',
    SPOKE_GEMINI_VOICE: 'Zephyr; drop',
  });
  deep(rejected, defaults);
  deep(resolveGeminiModels({ SPOKE_GEMINI_LIVE_MODEL: 'x'.repeat(120), SPOKE_GEMINI_STT_MODEL: '' }), defaults);
});

test('gemini socket url targets the v1beta BidiGenerateContent endpoint with an encoded key', () => {
  const url = geminiSocketUrl('gemini-transcribe-live-1', 'a b+c/d');
  eq(url, `${GEMINI_WS_ENDPOINT}?key=a%20b%2Bc%2Fd`);
  ok(url.startsWith('wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key='));
  assert.throws(() => geminiSocketUrl('gemini-transcribe-live-1', '   '), RangeError);
  assert.throws(() => geminiSocketUrl('bad model', 'key'), RangeError);
});

test('gemini-stt setup requests verbatim transcription with text output and no live context', () => {
  const setup = JSON.parse(buildGeminiSttSetup('gemini-transcribe-live-1')).setup;
  eq(setup.model, 'models/gemini-transcribe-live-1');
  deep(setup.generationConfig, { responseModalities: ['TEXT'] });
  deep(setup.inputAudioTranscription, { mode: 'VERBATIM' });
  eq(setup.systemInstruction, undefined);
  eq(setup.outputAudioTranscription, undefined);
  eq(setup.generationConfig.speechConfig, undefined);
  assert.throws(() => buildGeminiSttSetup('models/'), RangeError);
});

test('gemini-live setup requests native audio output, transcripts and bounded board context', () => {
  const setup = JSON.parse(buildGeminiLiveSetup('gemini-3.8-live', 'Puck', 'Board: 3 items\n- booking reminder')).setup;
  eq(setup.model, 'models/gemini-3.8-live');
  deep(setup.generationConfig.responseModalities, ['AUDIO']);
  eq(setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Puck');
  deep(setup.inputAudioTranscription, {});
  deep(setup.outputAudioTranscription, {});
  deep(setup.contextWindowCompression, { slidingWindow: {} });
  const instruction: string = setup.systemInstruction.parts[0].text;
  ok(instruction.includes('Board: 3 items\n- booking reminder'));
  ok(instruction.startsWith('You are Spoke'));

  const plain = JSON.parse(buildGeminiLiveSetup('gemini-4-live', 'bad voice!', '')).setup;
  const reference = JSON.parse(buildGeminiLiveSetup('gemini-4-live', 'Zephyr', '')).setup;
  eq(plain.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, DEFAULT_GEMINI_VOICE);
  eq(plain.systemInstruction.parts[0].text, reference.systemInstruction.parts[0].text);
  ok(!plain.systemInstruction.parts[0].text.includes('Board context'));

  const huge = JSON.parse(buildGeminiLiveSetup('gemini-4-live', 'Zephyr', 'y'.repeat(50_000))).setup;
  const boundedInstruction: string = huge.systemInstruction.parts[0].text;
  ok(boundedInstruction.length <= 345 + 20 + MAX_CONTEXT_CHARS + 8, `instruction length ${boundedInstruction.length}`);
  ok(boundedInstruction.endsWith('y'.repeat(100)));
  assert.throws(() => buildGeminiLiveSetup('bad/model', 'Zephyr', ''), RangeError);
});

test('live context updates use contextUpdate for gemini-4-live and clientContent for earlier live models', () => {
  const four = JSON.parse(buildGeminiContextMessage('gemini-4-live', 'Board: updated') ?? 'null');
  ok(four.contextUpdate.systemInstruction.parts[0].text.includes('Board: updated'));
  eq(four.clientContent, undefined);
  eq(four.contextUpdate.tools, undefined);

  const earlier = JSON.parse(buildGeminiContextMessage('gemini-3.8-live', 'Board: updated') ?? 'null');
  eq(earlier.contextUpdate, undefined);
  eq(earlier.clientContent.turnComplete, false);
  eq(earlier.clientContent.turns.length, 1);
  eq(earlier.clientContent.turns[0].role, 'user');
  ok(earlier.clientContent.turns[0].parts[0].text.includes('Board: updated'));

  eq(buildGeminiContextMessage('gemini-4-live', '   \u0000 '), null);
  eq(buildGeminiContextMessage('gemini-3.8-live', ''), null);
  const bounded = JSON.parse(buildGeminiContextMessage('gemini-4-live', 'z'.repeat(20_000)) ?? 'null');
  ok(bounded.contextUpdate.systemInstruction.parts[0].text.endsWith('z'.repeat(50)));
  ok(bounded.contextUpdate.systemInstruction.parts[0].text.length < 345 + 20 + MAX_CONTEXT_CHARS + 8);
});

test('boundContext normalizes, strips control characters and respects character and byte limits', () => {
  eq(boundContext(undefined), '');
  eq(boundContext(42), '');
  eq(boundContext('  a\r\nb\rc\u0000d\u0007e\tf  '), 'a\nb\ncde\tf');
  eq(boundContext('a\n\n\n\n\nb'), 'a\n\nb');
  eq(boundContext('x'.repeat(MAX_CONTEXT_CHARS + 500)).length, MAX_CONTEXT_CHARS);
  const emoji = boundContext('😀'.repeat(4000));
  ok(Buffer.byteLength(emoji, 'utf8') <= MAX_CONTEXT_BYTES);
  ok(emoji.length > 0 && emoji.length % 2 === 0);
  ok(!emoji.includes('�'));
  eq(boundContext('ok \ud800 lone'), 'ok  lone');
  const mixed = boundContext(`${'a'.repeat(MAX_CONTEXT_CHARS - 2)}😀tail`);
  ok(Buffer.byteLength(mixed, 'utf8') <= MAX_CONTEXT_BYTES);
  eq(mixed, 'a'.repeat(MAX_CONTEXT_CHARS - 2));
  const payload = JSON.stringify({ type: 'Context', text: '"'.repeat(MAX_CONTEXT_CHARS) });
  ok(Buffer.byteLength(payload, 'utf8') < 16 * 1024);
});

test('audio frames are sent as base64 realtime input with the 16kHz mime type', () => {
  const frame = pcmChunk([1, -1, 32767, -32768]);
  const parsed = JSON.parse(buildGeminiAudioMessage(frame));
  eq(parsed.realtimeInput.audio.mimeType, GEMINI_INPUT_MIME);
  deep(decodeBase64(parsed.realtimeInput.audio.data), frame);
  eq(encodeBase64(frame), Buffer.from(frame).toString('base64'));
  deep(JSON.parse(buildGeminiStreamEnd()), { realtimeInput: { audioStreamEnd: true } });
  eq(decodeBase64('***not-base64***'), null);
  const large = new Uint8Array(2560).map((_, index) => index % 251);
  deep(decodeBase64(encodeBase64(large)), large);
});

test('gemini-stt parser emits interim updates and final transcripts without duplicates', () => {
  const parser = new GeminiTranscript();
  const events: (SpeechResultEventLike | null)[] = [];
  eq(parser.handle(JSON.parse('{"setupComplete":{}}')), null);
  eq(parser.handle(JSON.parse('{"serverContent":{}}')), null);
  events.push(parser.handle(JSON.parse('{"serverContent":{"interimInputTranscription":{"text":"add a"}}}')));
  eq(events[0]?.resultIndex, 0);
  eq(events[0]?.results[0].isFinal, false);
  eq(events[0]?.results[0][0].transcript, 'add a');
  events.push(parser.handle(JSON.parse('{"serverContent":{"interimInputTranscription":{"text":"add a booking reminder"}}}')));
  eq(events[1]?.resultIndex, 0);
  eq(events[1]?.results.length, 1);
  eq(events[1]?.results[0][0].transcript, 'add a booking reminder');
  const final = parser.handle(
    JSON.parse('{"serverContent":{"inputTranscription":{"text":"add a booking reminder","languageCode":"en-US"}}}'),
  );
  eq(final?.resultIndex, 0);
  eq(final?.results[0].isFinal, true);
  eq(final?.results[0][0].transcript, 'add a booking reminder');
  events.push(final);
  eq(parser.handle(JSON.parse('{"serverContent":{"inputTranscription":{"text":"add a booking reminder"}}}')), null);
  eq(parser.handle(JSON.parse('{"serverContent":{"generationComplete":true}}')), null);
  eq(parser.handle(JSON.parse('{"serverContent":{"turnComplete":true}}')), null);
  events.push(parser.handle(JSON.parse('{"serverContent":{"interimInputTranscription":{"text":"and send it"}}}')));
  const secondFinal = parser.handle(
    JSON.parse('{"serverContent":{"inputTranscription":{"text":"and send it."},"generationComplete":true}}'),
  );
  eq(secondFinal?.resultIndex, 1);
  eq(secondFinal?.results[1].isFinal, true);
  eq(secondFinal?.results[1][0].transcript, 'and send it.');
  events.push(secondFinal);
  eq(parser.handle(JSON.parse('{"serverContent":{"inputTranscription":{"text":"and send it."}}}')), null);
  eq(parser.handle(JSON.parse('{"serverContent":{"turnComplete":true}}')), null);
  events.push(parser.handle(JSON.parse('{"serverContent":{"interimInputTranscription":{"text":"and send it."}}}')));
  const repeated = parser.handle(JSON.parse('{"serverContent":{"inputTranscription":{"text":"and send it."}}}'));
  eq(repeated?.resultIndex, 2);
  eq(repeated?.results[2].isFinal, true);
  eq(repeated?.results[2][0].transcript, 'and send it.');
  events.push(repeated);
  eq(parser.handle(JSON.parse('{"serverContent":{"turnComplete":true}}')), null);
  eq(events.length, 7);
  const result = consume(events);
  deep(result.finals, ['add a booking reminder', 'and send it.', 'and send it.']);
  deep(result.drafts, ['add a', 'add a booking reminder', '', 'and send it', '', 'and send it.', '']);
});

test('gemini-stt parser handles empty finals, completion promotion, metadata and reset', () => {
  const parser = new GeminiTranscript();
  eq(parser.handle('not json'), null);
  eq(parser.handle(null), null);
  eq(parser.handle(JSON.parse('{"usageMetadata":{"totalTokenCount":4}}')), null);
  const interim = parser.handle(JSON.parse('{"serverContent":{"interimInputTranscription":{"text":"um"}}}'));
  eq(interim?.resultIndex, 0);
  const cleared = parser.handle(JSON.parse('{"serverContent":{"inputTranscription":{"text":""}}}'));
  eq(cleared?.resultIndex, 0);
  eq(cleared?.results[0].isFinal, false);
  eq(cleared?.results[0][0].transcript, '');
  eq(parser.handle(JSON.parse('{"serverContent":{"generationComplete":true}}')), null);
  const second = parser.handle(JSON.parse('{"serverContent":{"interimInputTranscription":{"text":"hello there"}}}'));
  eq(second?.resultIndex, 1);
  const promoted = parser.handle(JSON.parse('{"serverContent":{"generationComplete":true}}'));
  eq(promoted?.resultIndex, 1);
  eq(promoted?.results[1].isFinal, true);
  eq(promoted?.results[1][0].transcript, 'hello there');
  eq(parser.handle(JSON.parse('{"serverContent":{"turnComplete":true}}')), null);
  eq(parser.handle(JSON.parse('{"serverContent":{"inputTranscription":{"text":"hello there"}}}')), null);
  const next = parser.handle(JSON.parse('{"serverContent":{"interimInputTranscription":{"text":"again"}}}'));
  eq(next?.resultIndex, 2);
  parser.reset();
  const fresh = parser.handle(JSON.parse('{"serverContent":{"interimInputTranscription":{"text":"fresh"}}}'));
  eq(fresh?.resultIndex, 0);
  eq(fresh?.results.length, 1);
  eq(fresh?.results[0][0].transcript, 'fresh');
});

test('gemini-live parser emits only user speech as results and separates assistant output', () => {
  const parser = new GeminiLiveTranscript();
  const speech: (SpeechResultEventLike | null)[] = [];
  eq(parser.handle(JSON.parse('{"setupComplete":{}}'))?.setupComplete, true);
  const first = parser.handle(JSON.parse('{"serverContent":{"inputTranscription":{"text":"add a"}}}'));
  ok(first);
  speech.push(first.speech);
  eq(first.speech?.resultIndex, 0);
  eq(first.speech?.results[0].isFinal, false);
  eq(first.speech?.results[0][0].transcript, 'add a');
  deep(first.audio, []);

  const second = parser.handle(JSON.parse('{"serverContent":{"inputTranscription":{"text":"add a booking reminder"}}}'));
  ok(second);
  speech.push(second.speech);
  eq(second.speech?.resultIndex, 0);
  eq(second.speech?.results.length, 1);
  eq(second.speech?.results[0][0].transcript, 'add a booking reminder');

  const audioBytes = pcmChunk([100, -100]);
  const modelTurn = parser.handle(
    JSON.parse(
      JSON.stringify({
        serverContent: {
          modelTurn: { parts: [{ inlineData: { data: encodeBase64(audioBytes), mimeType: GEMINI_OUTPUT_MIME } }] },
        },
      }),
    ),
  );
  ok(modelTurn);
  speech.push(modelTurn.speech);
  eq(modelTurn.speech?.resultIndex, 0);
  eq(modelTurn.speech?.results[0].isFinal, true);
  eq(modelTurn.speech?.results[0][0].transcript, 'add a booking reminder');
  eq(modelTurn.audio.length, 1);
  deep(modelTurn.audio[0], audioBytes);

  const assistant = parser.handle(
    JSON.parse(
      '{"serverContent":{"outputTranscription":{"text":"Sure, I added a booking"},"modelTurn":{"parts":[{"inlineData":{"data":"AAAA","mimeType":"audio/pcm;rate=24000"}}]}}}',
    ),
  );
  ok(assistant);
  eq(assistant.speech, null);
  eq(assistant.assistantDelta, 'Sure, I added a booking');
  eq(assistant.audio.length, 1);
  const more = parser.handle(JSON.parse('{"serverContent":{"outputTranscription":{"text":"Sure, I added a booking reminder."}}}'));
  eq(more?.speech, null);
  eq(more?.assistantDelta, ' reminder.');
  const complete = parser.handle(JSON.parse('{"serverContent":{"turnComplete":true,"generationComplete":true}}'));
  ok(complete);
  eq(complete.speech, null);
  eq(complete.turnComplete, true);
  eq(complete.generationComplete, true);

  const nextUser = parser.handle(JSON.parse('{"serverContent":{"inputTranscription":{"text":"add a booking reminder"}}}'));
  eq(nextUser?.speech?.resultIndex, 1);
  eq(nextUser?.speech?.results[1].isFinal, false);
  eq(nextUser?.speech?.results[0].isFinal, true);
  speech.push(nextUser?.speech ?? null);
  const nextTurn = parser.handle(
    JSON.parse('{"serverContent":{"modelTurn":{"parts":[{"inlineData":{"data":"AAAA","mimeType":"audio/pcm;rate=24000"}}]}}}'),
  );
  eq(nextTurn?.speech?.resultIndex, 1);
  eq(nextTurn?.speech?.results[1].isFinal, true);
  speech.push(nextTurn?.speech ?? null);

  const result = consume(speech);
  deep(result.finals, ['add a booking reminder', 'add a booking reminder']);
  ok(result.finals.every((text) => !text.includes('Sure')));
  deep(result.drafts, ['add a', 'add a booking reminder', '', 'add a booking reminder', '']);
});

test('gemini-live parser merges delta and cumulative transcription chunks without false duplicates', () => {
  const parser = new GeminiLiveTranscript();
  const deltaA = parser.handle(JSON.parse('{"serverContent":{"inputTranscription":{"text":"book"}}}'));
  const deltaB = parser.handle(JSON.parse('{"serverContent":{"inputTranscription":{"text":"a table"}}}'));
  eq(deltaA?.speech?.results[0][0].transcript, 'book');
  eq(deltaB?.speech?.results[0][0].transcript, 'book a table');
  eq(parser.handle(JSON.parse('{"serverContent":{"inputTranscription":{"text":"book a table"}}}'))?.speech, null);
  const grown = parser.handle(JSON.parse('{"serverContent":{"inputTranscription":{"text":"book a table for four"}}}'));
  eq(grown?.speech?.results[0][0].transcript, 'book a table for four');
  const punctuation = parser.handle(JSON.parse('{"serverContent":{"inputTranscription":{"text":", please"}}}'));
  eq(punctuation?.speech?.results[0][0].transcript, 'book a table for four, please');
  const cumulative = parser.handle(JSON.parse('{"serverContent":{"inputTranscription":{"text":"book a table for four, please now"}}}'));
  eq(cumulative?.speech?.results[0][0].transcript, 'book a table for four, please now');
  eq(parser.handle(JSON.parse('{"serverContent":{"inputTranscription":{"text":"book a table for four, please now"}}}'))?.speech, null);
  const done = parser.handle(JSON.parse('{"serverContent":{"generationComplete":true}}'));
  eq(done?.speech?.results[0].isFinal, true);
  eq(done?.speech?.results[0][0].transcript, 'book a table for four, please now');
  const closed = parser.handle(JSON.parse('{"serverContent":{"turnComplete":true}}'));
  eq(closed?.speech, null);
  eq(closed?.turnComplete, true);
  eq(parser.handle(JSON.parse('{"serverContent":{"interimInputTranscription":{"text":"ignored"}}}'))?.speech, null);
  eq(parser.handle(JSON.parse('{"serverContent":{"inputTranscription":{"text":"   "}}}'))?.speech, null);
  eq(parser.handle(JSON.parse('{"serverContent":{"modelTurn":{"parts":[{"inlineData":{"data":"!!","mimeType":"audio/pcm;rate=24000"}}]}}}'))?.audio.length, 0);
  eq(parser.handle(JSON.parse('{"serverContent":{"modelTurn":{"parts":[{"inlineData":{"data":"AAAA","mimeType":"image/png"}}]}}}'))?.audio.length, 0);
});

test('gemini-live parser keeps the user utterance open across a barge-in interruption', () => {
  const parser = new GeminiLiveTranscript();
  const audio = encodeBase64(pcmChunk([10, 20]));
  const user = parser.handle(JSON.parse('{"serverContent":{"inputTranscription":{"text":"make it a sketch"}}}'));
  eq(user?.speech?.results[0].isFinal, false);
  const turn = parser.handle(
    JSON.parse(`{"serverContent":{"modelTurn":{"parts":[{"inlineData":{"data":"${audio}","mimeType":"audio/pcm;rate=24000"}}]}}}`),
  );
  eq(turn?.speech?.results[0].isFinal, true);
  eq(turn?.audio.length, 1);
  const assistant = parser.handle(JSON.parse('{"serverContent":{"outputTranscription":{"text":"Sure"}}}'));
  eq(assistant?.assistantDelta, 'Sure');
  const interrupted = parser.handle(JSON.parse('{"serverContent":{"interrupted":true}}'));
  eq(interrupted?.interrupted, true);
  eq(interrupted?.speech, null);
  const barge = parser.handle(JSON.parse('{"serverContent":{"inputTranscription":{"text":"wait, stop"}}}'));
  eq(barge?.speech?.resultIndex, 1);
  eq(barge?.speech?.results[1].isFinal, false);
  eq(barge?.speech?.results[1][0].transcript, 'wait, stop');
  const bargeGrown = parser.handle(JSON.parse('{"serverContent":{"inputTranscription":{"text":"wait, stop, go back"}}}'));
  eq(bargeGrown?.speech?.resultIndex, 1);
  eq(bargeGrown?.speech?.results[1][0].transcript, 'wait, stop, go back');
  const reply = parser.handle(
    JSON.parse(`{"serverContent":{"modelTurn":{"parts":[{"inlineData":{"data":"${audio}","mimeType":"audio/pcm;rate=24000"}}]}}}`),
  );
  eq(reply?.speech?.resultIndex, 1);
  eq(reply?.speech?.results[1].isFinal, true);
  eq(reply?.speech?.results[1][0].transcript, 'wait, stop, go back');
  const assistantAgain = parser.handle(JSON.parse('{"serverContent":{"outputTranscription":{"text":"Okay"}}}'));
  eq(assistantAgain?.assistantDelta, 'Okay');
  eq(parser.handle(JSON.parse('{"serverContent":{"turnComplete":true}}'))?.speech, null);
  eq(parser.handle(JSON.parse('{"goAway":{"timeLeft":"5s"}}'))?.goAway, true);
  eq(parser.handle('nope'), null);
});

class FakePlaybackSource {
  buffer: { duration: number; getChannelData(channel: number): Float32Array } | null = null;
  onended: (() => void) | null = null;
  started: number | null = null;
  stopped = false;
  connected: unknown[] = [];
  connect(destination: unknown): void {
    this.connected.push(destination);
  }
  start(when?: number): void {
    this.started = when ?? 0;
  }
  stop(): void {
    this.stopped = true;
  }
}

class FakePlaybackContext {
  currentTime = 0;
  destination = { name: 'destination' };
  state = 'suspended';
  closed = false;
  resumed = 0;
  buffers: { channels: number; length: number; sampleRate: number; data: Float32Array }[] = [];
  sources: FakePlaybackSource[] = [];
  async resume(): Promise<void> {
    this.resumed += 1;
    this.state = 'running';
  }
  async close(): Promise<void> {
    this.closed = true;
    this.state = 'closed';
  }
  createBuffer(channels: number, length: number, sampleRate: number) {
    const data = new Float32Array(length);
    const entry = { channels, length, sampleRate, data };
    this.buffers.push(entry);
    return { duration: length / sampleRate, getChannelData: () => data };
  }
  createBufferSource(): FakePlaybackSource {
    const source = new FakePlaybackSource();
    this.sources.push(source);
    return source;
  }
}

test('gemini audio player schedules 24kHz PCM gaplessly and cancels queued playback', () => {
  const ctx = new FakePlaybackContext();
  const player = new GeminiAudioPlayer(() => ctx);
  const first = pcmChunk([16384, -16384, 32767, -32768]);
  player.enqueue(first);
  eq(ctx.resumed, 1);
  eq(ctx.buffers.length, 1);
  eq(ctx.buffers[0].sampleRate, GEMINI_OUTPUT_RATE);
  eq(ctx.buffers[0].channels, 1);
  eq(ctx.buffers[0].data[0], 0.5);
  eq(ctx.buffers[0].data[1], -0.5);
  eq(ctx.buffers[0].data[2], 32767 / 32768);
  eq(ctx.buffers[0].data[3], -1);
  eq(ctx.sources[0].started, 0.06);
  eq(ctx.sources[0].connected[0], ctx.destination);
  eq(player.active, 1);

  const second = pcmChunk([1, 2, 3, 4, 5, 6]);
  player.enqueue(second);
  eq(ctx.sources[1].started, 0.06 + 4 / 24000);
  eq(player.active, 2);

  ctx.sources[0].onended?.();
  eq(player.active, 1);

  player.cancel();
  eq(ctx.sources[1].stopped, true);
  eq(ctx.sources[1].onended, null);
  eq(player.active, 0);
  ctx.currentTime = 2.5;
  player.enqueue(pcmChunk([7, 8]));
  eq(ctx.sources[2].started, 2.56);
  eq(player.active, 1);

  player.close();
  eq(ctx.sources[2].stopped, true);
  eq(ctx.closed, true);
  eq(player.contextOpen, false);
  player.enqueue(pcmChunk([9, 10]));
  eq(ctx.sources.length, 3);
  player.close();
  eq(ctx.sources[2].stopped, true);
});

test('gemini audio player tolerates missing audio support and odd byte counts', () => {
  const silent = new GeminiAudioPlayer(() => null);
  silent.enqueue(pcmChunk([1, 2]));
  eq(silent.active, 0);
  eq(silent.contextOpen, false);
  silent.cancel();
  silent.close();

  const ctx = new FakePlaybackContext();
  const player = new GeminiAudioPlayer(() => ctx);
  player.enqueue(new Uint8Array([1, 2, 3]));
  eq(ctx.buffers[0].length, 1);
  player.enqueue(new Uint8Array([1]));
  eq(ctx.sources.length, 1);
  const unaligned = new Uint8Array(6);
  unaligned.set([0, 0, 0, 0, 0, 0]);
  player.enqueue(unaligned.subarray(1, 5));
  eq(ctx.buffers[1].length, 2);
});

class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeSocket[] = [];
  url: string;
  protocols: string | string[];
  readyState = 0;
  bufferedAmount = 0;
  binaryType = 'blob';
  onopen: ((event?: unknown) => void) | null = null;
  onerror: ((event?: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number; reason?: string }) => void) | null = null;
  sent: unknown[] = [];
  constructor(url: string, protocols?: string | string[]) {
    this.url = url;
    this.protocols = protocols ?? '';
    FakeSocket.instances.push(this);
  }
  static reset(): void {
    FakeSocket.instances = [];
  }
  static last(): FakeSocket | undefined {
    return FakeSocket.instances[FakeSocket.instances.length - 1];
  }
  send(data: unknown): void {
    this.sent.push(data);
  }
  close(code = 1000): void {
    if (this.readyState === FakeSocket.CLOSED) return;
    this.readyState = FakeSocket.CLOSING;
    queueMicrotask(() => {
      this.readyState = FakeSocket.CLOSED;
      this.onclose?.({ code });
    });
  }
  open(): void {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.({});
  }
  receive(data: unknown): void {
    this.onmessage?.({ data });
  }
  remoteClose(code = 1000): void {
    this.readyState = FakeSocket.CLOSED;
    this.onclose?.({ code });
  }
  texts(): unknown[] {
    return this.sent.filter((item) => typeof item === 'string').map((item) => JSON.parse(item as string) as unknown);
  }
}

class FakeTrack {
  stopped = false;
  stop(): void {
    this.stopped = true;
  }
}

class FakeMediaStream {
  tracks = [new FakeTrack()];
  getTracks(): FakeTrack[] {
    return this.tracks;
  }
}

class FakeGain {
  gain = { value: 1 };
  connected: unknown[] = [];
  connect(destination: unknown): void {
    this.connected.push(destination);
  }
  disconnect(): void {}
}

class FakeSource {
  connected: unknown[] = [];
  connect(destination: unknown): void {
    this.connected.push(destination);
  }
  disconnect(): void {}
}

class FakeWorkletNode {
  static instances: FakeWorkletNode[] = [];
  port: { onmessage: ((event: { data: unknown }) => void) | null; close: () => void; closed: boolean };
  onprocessorerror: (() => void) | null = null;
  connected: unknown[] = [];
  constructor() {
    this.port = {
      onmessage: null,
      closed: false,
      close: () => {
        this.port.closed = true;
      },
    };
    FakeWorkletNode.instances.push(this);
  }
  connect(destination: unknown): void {
    this.connected.push(destination);
  }
  disconnect(): void {}
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  currentTime = 0;
  destination = { name: 'destination' };
  state = 'suspended';
  closed = false;
  workletLoaded = false;
  audioWorklet = {
    addModule: async (_url: string) => {
      this.workletLoaded = true;
    },
  };
  gains: FakeGain[] = [];
  sources: FakePlaybackSource[] = [];
  buffers: { channels: number; length: number; sampleRate: number; data: Float32Array }[] = [];
  constructor() {
    FakeAudioContext.instances.push(this);
  }
  async resume(): Promise<void> {
    this.state = 'running';
  }
  async close(): Promise<void> {
    this.closed = true;
    this.state = 'closed';
  }
  createMediaStreamSource(_stream: unknown): FakeSource {
    return new FakeSource();
  }
  createGain(): FakeGain {
    const gain = new FakeGain();
    this.gains.push(gain);
    return gain;
  }
  createBuffer(channels: number, length: number, sampleRate: number) {
    const data = new Float32Array(length);
    const entry = { channels, length, sampleRate, data };
    this.buffers.push(entry);
    return { duration: length / sampleRate, getChannelData: () => data };
  }
  createBufferSource(): FakePlaybackSource {
    const source = new FakePlaybackSource();
    this.sources.push(source);
    return source;
  }
}

const activeRecognitions: DeepgramRecognition[] = [];
const globalScope = globalThis as unknown as Record<string, unknown>;
const savedGlobals = {
  WebSocket: globalScope.WebSocket,
  AudioContext: globalScope.AudioContext,
  AudioWorkletNode: globalScope.AudioWorkletNode,
  location: globalScope.location,
  navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
};
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  writable: true,
  value: { mediaDevices: { getUserMedia: async () => new FakeMediaStream() } },
});
globalScope.WebSocket = FakeSocket;
globalScope.AudioContext = FakeAudioContext;
globalScope.AudioWorkletNode = FakeWorkletNode;
globalScope.location = { protocol: 'http:', host: '127.0.0.1:5173' };

after(() => {
  for (const rec of activeRecognitions) {
    try {
      rec.abort();
    } catch {
      void 0;
    }
  }
  globalScope.WebSocket = savedGlobals.WebSocket;
  globalScope.AudioContext = savedGlobals.AudioContext;
  globalScope.AudioWorkletNode = savedGlobals.AudioWorkletNode;
  if (savedGlobals.location === undefined) delete globalScope.location;
  else globalScope.location = savedGlobals.location;
  if (savedGlobals.navigator) Object.defineProperty(globalThis, 'navigator', savedGlobals.navigator);
  else delete globalScope.navigator;
});

interface RecognitionRig {
  rec: DeepgramRecognition;
  sock: FakeSocket;
  events: SpeechResultEventLike[];
  errors: { error: string; message?: string }[];
  state: { starts: number; ends: number };
  frame: ArrayBuffer;
}

async function startRecognition(model: DeepgramModel, context?: () => string): Promise<RecognitionRig> {
  FakeSocket.reset();
  FakeAudioContext.instances = [];
  FakeWorkletNode.instances = [];
  const rec = new DeepgramRecognition(model);
  activeRecognitions.push(rec);
  if (context) rec.getContext = context;
  const events: SpeechResultEventLike[] = [];
  const errors: { error: string; message?: string }[] = [];
  const state = { starts: 0, ends: 0 };
  rec.onstart = () => {
    state.starts += 1;
  };
  rec.onresult = (event) => events.push(event);
  rec.onerror = (event) => errors.push(event);
  rec.onend = () => {
    state.ends += 1;
  };
  rec.start();
  const sock = await waitFor(() => FakeSocket.last(), 'socket');
  sock.open();
  await waitFor(() => state.starts === 1, 'recognition start');
  const frame = new ArrayBuffer(2560);
  return { rec, sock, events, errors, state, frame };
}

test('recognition exposes every voice option and rejects unknown models', () => {
  deep([...SPEECH_MODELS], ['flux', 'nova-3', 'gemini-stt', 'gemini-live', 'moonshine', 'whisper', 'parakeet']);
  for (const model of SPEECH_MODELS) eq(new DeepgramRecognition(model).model, model);
  eq(new DeepgramRecognition().model, 'flux');
  assert.throws(() => new DeepgramRecognition('gemini-live-2' as DeepgramModel), RangeError);
  assert.throws(() => new DeepgramRecognition('browser' as DeepgramModel), RangeError);
});

test('gemini-live recognition sends bounded context, plays audio, and never reports assistant speech as user speech', async () => {
  let context = 'Board: Pocket Kyoto\nIdeas: 3';
  const rig = await startRecognition('gemini-live', () => context);
  const { rec, sock, events, errors, state, frame } = rig;
  eq(sock.url, 'ws://127.0.0.1:5173/__spoke/speech?model=gemini-live');
  eq(sock.protocols, 'spoke-pcm-v1');
  deep(sock.texts()[0], { type: 'Context', text: context });

  const captureNode = FakeWorkletNode.instances[0];
  ok(captureNode.port.onmessage);
  captureNode.port.onmessage({ data: frame });
  ok(sock.sent.includes(frame));

  context = 'Board: Pocket Kyoto\nIdeas: 4';
  rec.syncContext();
  rec.syncContext();
  deep(sock.texts()[1], { type: 'Context', text: context });
  eq(sock.texts().length, 2);

  sock.receive(JSON.stringify({ setupComplete: {} }));
  sock.receive(JSON.stringify({ serverContent: { inputTranscription: { text: 'add a' } } }));
  sock.receive(JSON.stringify({ serverContent: { inputTranscription: { text: 'add a booking reminder' } } }));
  eq(events.length, 2);
  eq(events[0].results[0].isFinal, false);
  eq(events[1].results[0][0].transcript, 'add a booking reminder');

  const pcm = pcmChunk([16384, -16384, 8192, -8192]);
  const audioMessage = (samples: number[]) =>
    JSON.stringify({
      serverContent: {
        modelTurn: { parts: [{ inlineData: { data: encodeBase64(pcmChunk(samples)), mimeType: 'audio/pcm;rate=24000' } }] },
      },
    });
  sock.receive(audioMessage([16384, -16384, 8192, -8192]));
  eq(events.length, 3);
  eq(events[2].results[0].isFinal, true);
  eq(events[2].results[0][0].transcript, 'add a booking reminder');
  const playback = FakeAudioContext.instances.find((ctx) => !ctx.workletLoaded);
  ok(playback, 'playback context should be created for live audio');
  eq(playback.sources.length, 1);
  eq(playback.sources[0].started, 0.06);
  eq(playback.buffers[0].sampleRate, GEMINI_OUTPUT_RATE);
  eq(playback.buffers[0].data[0], 0.5);
  deep(decodeBase64(encodeBase64(pcm)), pcm);

  sock.receive(
    JSON.stringify({
      serverContent: {
        outputTranscription: { text: 'Added a booking reminder.' },
        modelTurn: { parts: [{ inlineData: { data: encodeBase64(pcmChunk([100, 200])), mimeType: 'audio/pcm;rate=24000' } }] },
      },
    }),
  );
  eq(events.length, 3);
  eq(playback.sources.length, 2);
  ok((playback.sources[1].started ?? 0) > (playback.sources[0].started ?? 0));

  sock.receive(JSON.stringify({ serverContent: { interrupted: true } }));
  ok(playback.sources.every((source) => source.stopped));
  sock.receive(audioMessage([1, 2, 3, 4]));
  eq(playback.sources.length, 3);
  eq(playback.sources[2].started, 0.06);
  eq(playback.sources[2].stopped, false);

  sock.receive(JSON.stringify({ serverContent: { turnComplete: true, generationComplete: true } }));
  eq(events.length, 3);

  sock.receive(JSON.stringify({ serverContent: { inputTranscription: { text: 'add a booking reminder' } } }));
  eq(events.length, 4);
  eq(events[3].resultIndex, 1);
  eq(events[3].results[1].isFinal, false);
  sock.receive(audioMessage([5, 6, 7, 8]));
  eq(events.length, 5);
  eq(events[4].resultIndex, 1);
  eq(events[4].results[1].isFinal, true);
  eq(events[4].results[1][0].transcript, 'add a booking reminder');
  const finals = consume(events).finals;
  deep(finals, ['add a booking reminder', 'add a booking reminder']);
  ok(finals.every((text) => !text.includes('Added')));

  sock.receive(JSON.stringify({ goAway: { timeLeft: '12s' } }));
  await waitFor(() => state.ends === 1, 'clean end');
  deep(errors, []);
  eq(playback.closed, true);
  ok(playback.sources.every((source) => source.stopped));
  eq(sock.readyState, FakeSocket.CLOSED);
});

test('gemini-live recognition abort cancels playback and capture immediately', async () => {
  const rig = await startRecognition('gemini-live', () => 'Board: one item');
  const { rec, sock, errors, state } = rig;
  sock.receive(
    JSON.stringify({
      serverContent: {
        inputTranscription: { text: 'hello' },
        modelTurn: { parts: [{ inlineData: { data: encodeBase64(pcmChunk([10, 20, 30, 40])), mimeType: 'audio/pcm;rate=24000' } }] },
      },
    }),
  );
  const playback = FakeAudioContext.instances.find((ctx) => !ctx.workletLoaded);
  ok(playback, 'playback context should exist');
  eq(playback.sources.length, 1);
  eq(playback.sources[0].stopped, false);
  rec.abort();
  eq(playback.sources[0].stopped, true);
  eq(playback.closed, true);
  const capture = FakeAudioContext.instances.find((ctx) => ctx.workletLoaded);
  ok(capture, 'capture context should exist');
  eq(capture.closed, true);
  await waitFor(() => state.ends === 1, 'end after abort');
  deep(errors, []);
  eq(sock.readyState, FakeSocket.CLOSED);
  eq(rig.events.length, 1);
  eq(rig.events[0].results[0].isFinal, true);
  rec.syncContext();
  eq(sock.texts().length, 1);
});

test('gemini-stt recognition relays verbatim transcripts, closes with CloseStream and never sends context', async () => {
  const rig = await startRecognition('gemini-stt', () => 'Board: secret context');
  const { rec, sock, events, errors, state, frame } = rig;
  eq(sock.url, 'ws://127.0.0.1:5173/__spoke/speech?model=gemini-stt');
  eq(sock.texts().length, 0);
  rec.syncContext();
  eq(sock.texts().length, 0);
  FakeWorkletNode.instances[0].port.onmessage?.({ data: frame });
  ok(sock.sent.includes(frame));

  sock.receive(JSON.stringify({ setupComplete: {} }));
  sock.receive(JSON.stringify({ serverContent: { interimInputTranscription: { text: 'um so' } } }));
  sock.receive(JSON.stringify({ serverContent: { inputTranscription: { text: 'um so add a note', languageCode: 'en-US' } } }));
  eq(events.length, 2);
  eq(events[1].results[0].isFinal, true);
  eq(events[1].results[0][0].transcript, 'um so add a note');

  rec.stop();
  deep(sock.texts()[0], { type: 'CloseStream' });
  sock.receive(JSON.stringify({ serverContent: { generationComplete: true, turnComplete: true } }));
  sock.remoteClose(1000);
  await waitFor(() => state.ends === 1, 'end after stop');
  deep(errors, []);
  eq(FakeAudioContext.instances.length, 1);
  ok(sock.texts().every((item) => (item as { type?: string }).type !== 'Context'));
});

test('existing flux, nova-3 and local voice options keep the Deepgram recognition interface', async () => {
  for (const model of ['flux', 'nova-3', 'moonshine', 'whisper', 'parakeet'] as const) {
    const rig = await startRecognition(model, () => 'Board: ignored for this model');
    const { rec, sock, events, state, frame } = rig;
    eq(sock.url, `ws://127.0.0.1:5173/__spoke/speech?model=${model}`);
    eq(sock.texts().length, 0);
    rec.syncContext();
    eq(sock.texts().length, 0);
    FakeWorkletNode.instances[0].port.onmessage?.({ data: frame });
    ok(sock.sent.includes(frame));
    if (model === 'nova-3') {
      sock.receive(
        JSON.stringify({ type: 'Results', is_final: true, channel: { alternatives: [{ transcript: `heard on ${model}` }] } }),
      );
      eq(events.length, 1);
      eq(events[0].results[0].isFinal, true);
      eq(events[0].results[0][0].transcript, `heard on ${model}`);
    } else {
      sock.receive(JSON.stringify({ type: 'Ready', engine: model }));
      sock.receive(JSON.stringify({ type: 'TurnInfo', event: 'Update', turn_index: 0, transcript: `heard on` }));
      sock.receive(JSON.stringify({ type: 'TurnInfo', event: 'EndOfTurn', turn_index: 0, transcript: `heard on ${model}` }));
      eq(events.length, 2);
      eq(events[0].results[0].isFinal, false);
      eq(events[0].results[0][0].transcript, 'heard on');
      eq(events[1].results[0].isFinal, true);
      eq(events[1].results[0][0].transcript, `heard on ${model}`);
    }
    rec.abort();
    await waitFor(() => state.ends === 1, `end for ${model}`);
    eq(FakeAudioContext.instances.length, 1);
  }
  const parser = new DeepgramTranscript();
  eq(parser.handle(JSON.parse('{"type":"Results","is_final":false,"channel":{"alternatives":[{"transcript":"hi"}]}}'))?.results[0].isFinal, false);
});

interface UpstreamRecord {
  url: string;
  headers: Record<string, string | string[] | undefined>;
  messages: { text: string | null; binary: Buffer | null }[];
  socket: NodeWs;
}

interface RelayRig {
  port: number;
  upstreams: UpstreamRecord[];
  keyCalls: string[];
  localCalls: { model: string; closed: boolean }[];
  availability: Record<string, boolean>;
  close: () => Promise<void>;
}

const activeRigs: RelayRig[] = [];

after(async () => {
  for (const rig of activeRigs) await rig.close();
});

async function startRelay(options: SpeechPluginOptions = {}): Promise<RelayRig> {
  const upstreams: UpstreamRecord[] = [];
  const keyCalls: string[] = [];
  const localCalls: { model: string; closed: boolean }[] = [];
  const availability = { moonshine: true, whisper: false, parakeet: true };
  const upstreamServer = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>((resolve) => upstreamServer.once('listening', () => resolve()));
  const upstreamPort = (upstreamServer.address() as AddressInfo).port;
  upstreamServer.on('connection', (socket, req) => {
    const record: UpstreamRecord = { url: req.url ?? '', headers: req.headers, messages: [], socket };
    upstreams.push(record);
    socket.on('message', (data, isBinary) => {
      record.messages.push({ text: isBinary ? null : data.toString('utf8'), binary: isBinary ? Buffer.from(data as Buffer) : null });
    });
    socket.on('error', () => undefined);
  });

  let middleware: ((req: IncomingMessage, res: ServerResponse, next: () => void) => void) | null = null;
  const httpServer = createServer((req, res) => {
    if (middleware) middleware(req, res, () => {
      res.statusCode = 404;
      res.end('not found');
    });
    else {
      res.statusCode = 500;
      res.end('missing middleware');
    }
  });
  const plugin = speechPlugin({
    key:
      options.key ??
      (async (provider) => {
        keyCalls.push(provider);
        return provider === 'gemini' ? TEST_GEMINI_KEY : TEST_DEEPGRAM_KEY;
      }),
    upstreamUrl:
      options.upstreamUrl ??
      ((model, key, config) =>
        `ws://127.0.0.1:${upstreamPort}/up?model=${encodeURIComponent(model)}&key=${encodeURIComponent(key)}&stt=${encodeURIComponent(config.stt)}&live=${encodeURIComponent(config.live)}&voice=${encodeURIComponent(config.voice)}`),
    local: options.local ?? {
      handleLocal: (client, model) => {
        const entry = { model, closed: false };
        localCalls.push(entry);
        client.on('message', (data, isBinary) => {
          if (isBinary) return;
          if (data.toString('utf8').includes('CloseStream')) {
            client.send(JSON.stringify({ type: 'TurnInfo', event: 'Update', turn_index: 0, transcript: `local ${model}` }));
            client.send(JSON.stringify({ type: 'TurnInfo', event: 'EndOfTurn', turn_index: 0, transcript: `local ${model}` }));
            client.close(1000, 'done');
          }
        });
        client.on('close', () => {
          entry.closed = true;
        });
      },
      localAvailability: async () => availability,
    },
    gemini: options.gemini,
  });
  const fakeVite = {
    httpServer,
    middlewares: {
      use: (fn: (req: IncomingMessage, res: ServerResponse, next: () => void) => void) => {
        middleware = fn;
      },
    },
  };
  (plugin.configureServer as unknown as (server: unknown) => void)(fakeVite);
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const port = (httpServer.address() as AddressInfo).port;
  const rig: RelayRig = {
    port,
    upstreams,
    keyCalls,
    localCalls,
    availability,
    close: async () => {
      for (const record of upstreams) record.socket.terminate();
      await new Promise<void>((resolve) => upstreamServer.close(() => resolve()));
      httpServer.closeAllConnections();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
  activeRigs.push(rig);
  return rig;
}

interface RelayClient {
  socket: NodeWs;
  messages: Record<string, unknown>[];
  raw: string[];
  binary: Buffer[];
  closes: { code: number; reason: string }[];
  sendJson: (value: unknown) => void;
  sendFrame: (frame?: Buffer) => void;
  waitClose: () => Promise<{ code: number; reason: string }>;
}

function openRelay(rig: RelayRig, query: string, options: { protocol?: string | null; origin?: string | null } = {}): Promise<RelayClient> {
  const origin = options.origin === undefined ? `http://127.0.0.1:${rig.port}` : options.origin;
  const headers: Record<string, string> = {};
  if (origin !== null) headers.Origin = origin;
  const protocols = options.protocol === undefined ? 'spoke-pcm-v1' : options.protocol;
  const socket = protocols === null
    ? new NodeWs(`ws://127.0.0.1:${rig.port}/__spoke/speech${query}`, { headers })
    : new NodeWs(`ws://127.0.0.1:${rig.port}/__spoke/speech${query}`, protocols, { headers });
  const client: RelayClient = {
    socket,
    messages: [],
    raw: [],
    binary: [],
    closes: [],
    sendJson: (value) => socket.send(JSON.stringify(value)),
    sendFrame: (frame = Buffer.alloc(2560, 7)) => socket.send(frame, { binary: true }),
    waitClose: () => waitFor(() => client.closes[0], 'client close'),
  };
  socket.on('message', (data, isBinary) => {
    if (isBinary) {
      client.binary.push(Buffer.from(data as Buffer));
      return;
    }
    const text = data.toString('utf8');
    client.raw.push(text);
    try {
      client.messages.push(JSON.parse(text) as Record<string, unknown>);
    } catch {
      client.messages.push({ unparsed: text });
    }
  });
  socket.on('close', (code, reason) => client.closes.push({ code, reason: reason.toString() }));
  socket.on('error', () => undefined);
  return new Promise((resolve, reject) => {
    socket.once('open', () => resolve(client));
    socket.once('error', (error) => reject(error));
  });
}

test('gemini-stt relay hides credentials, sends verbatim setup, holds frames until setupComplete and finalizes on CloseStream', async () => {
  const rig = await startRelay();
  const client = await openRelay(rig, '?model=gemini-stt');
  const upstream = await waitFor(() => rig.upstreams[0], 'upstream connection');
  ok(upstream.url.includes(`key=${encodeURIComponent(TEST_GEMINI_KEY)}`));
  ok(upstream.url.includes('model=gemini-stt'));
  ok(upstream.url.includes(`stt=${encodeURIComponent(DEFAULT_GEMINI_STT_MODEL)}`));
  deep(rig.keyCalls, ['gemini']);
  const setup = await waitFor(() => upstream.messages[0], 'setup message');
  const parsedSetup = JSON.parse(setup.text ?? '').setup;
  eq(parsedSetup.model, `models/${DEFAULT_GEMINI_STT_MODEL}`);
  eq(parsedSetup.inputAudioTranscription.mode, 'VERBATIM');
  deep(parsedSetup.generationConfig.responseModalities, ['TEXT']);
  eq(parsedSetup.systemInstruction, undefined);

  const frame = Buffer.alloc(2560, 3);
  client.sendFrame(frame);
  client.sendFrame(Buffer.alloc(2560, 4));
  await sleep(30);
  eq(upstream.messages.length, 1);
  upstream.socket.send(JSON.stringify({ setupComplete: {} }));
  await waitFor(() => upstream.messages.length === 3, 'queued frames flushed');
  const firstAudio = JSON.parse(upstreamText(upstream, 1)).realtimeInput.audio;
  eq(firstAudio.mimeType, GEMINI_INPUT_MIME);
  deep(Buffer.from(firstAudio.data, 'base64'), frame);
  deep(Buffer.from(JSON.parse(upstreamText(upstream, 2)).realtimeInput.audio.data, 'base64'), Buffer.alloc(2560, 4));
  deep(client.messages[0], { setupComplete: {} });

  client.sendFrame(Buffer.alloc(2560, 5));
  await waitFor(() => upstream.messages.length === 4, 'live frame forwarded');
  deep(Buffer.from(JSON.parse(upstreamText(upstream, 3)).realtimeInput.audio.data, 'base64'), Buffer.alloc(2560, 5));

  client.sendJson({ type: 'Context', text: 'should never reach stt' });
  const closed = await client.waitClose();
  eq(closed.code, 1008);
  await sleep(20);
  eq(upstream.messages.length, 4);
  ok(upstream.messages.every((message) => !(message.text ?? '').includes('should never reach')));
});

test('gemini-stt relay flushes on audioStreamEnd and closes cleanly on generationComplete', async () => {
  const rig = await startRelay();
  const client = await openRelay(rig, '?model=gemini-stt');
  const upstream = await waitFor(() => rig.upstreams[0], 'upstream connection');
  await waitFor(() => upstream.messages[0], 'setup message');
  upstream.socket.send(JSON.stringify({ setupComplete: {} }));
  await waitFor(() => client.messages.length === 1, 'setupComplete relayed');
  client.sendJson({ type: 'CloseStream' });
  await waitFor(() => upstream.messages.length === 2, 'stream end sent');
  deep(JSON.parse(upstreamText(upstream, 1)), { realtimeInput: { audioStreamEnd: true } });
  upstream.socket.send(JSON.stringify({ serverContent: { inputTranscription: { text: 'final words' }, generationComplete: true } }));
  const closed = await client.waitClose();
  eq(closed.code, 1000);
  eq(closed.reason, 'done');
  ok(client.messages.some((message) => JSON.stringify(message).includes('final words')));
  ok(client.raw.every((text) => !text.includes(TEST_GEMINI_KEY)));
});

test('gemini relay reports an immediate upstream close as a failure instead of a clean restart', async () => {
  const rig = await startRelay();
  const client = await openRelay(rig, '?model=gemini-stt');
  const upstream = await waitFor(() => rig.upstreams[0], 'upstream connection');
  await waitFor(() => upstream.messages[0], 'setup message');
  upstream.socket.send(JSON.stringify({ setupComplete: {} }));
  await waitFor(() => client.messages.length === 1, 'setupComplete relayed');
  upstream.socket.close(1000);
  const closed = await client.waitClose();
  eq(closed.code, 1011);
  eq(closed.reason, 'speech service unavailable');
});

test('gemini-live relay sends bounded context only to live sessions and forwards updates after setup', async () => {
  const rig = await startRelay();
  const client = await openRelay(rig, '?model=gemini-live');
  const upstream = await waitFor(() => rig.upstreams[0], 'upstream connection');
  ok(upstream.url.includes('model=gemini-live'));
  ok(upstream.url.includes(`live=${encodeURIComponent(DEFAULT_GEMINI_LIVE_MODEL)}`));
  ok(upstream.url.includes(`voice=${encodeURIComponent(DEFAULT_GEMINI_VOICE)}`));
  await waitFor(() => upstream.messages[0], 'setup message');
  const setup = JSON.parse(upstream.messages[0].text ?? '').setup;
  eq(setup.model, `models/${DEFAULT_GEMINI_LIVE_MODEL}`);
  deep(setup.generationConfig.responseModalities, ['AUDIO']);
  eq(setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, DEFAULT_GEMINI_VOICE);
  deep(setup.inputAudioTranscription, {});
  deep(setup.outputAudioTranscription, {});
  ok(!setup.systemInstruction.parts[0].text.includes('Board context'));

  client.sendJson({ type: 'Context', text: 'Board: first context' });
  await sleep(30);
  eq(upstream.messages.length, 1);
  upstream.socket.send(JSON.stringify({ setupComplete: {} }));
  await waitFor(() => upstream.messages.length === 2, 'context update after setup');
  const update = JSON.parse(upstreamText(upstream, 1));
  ok(update.contextUpdate.systemInstruction.parts[0].text.includes('Board: first context'));
  eq(update.clientContent, undefined);

  client.sendFrame(Buffer.alloc(2560, 9));
  await waitFor(() => upstream.messages.length === 3, 'audio forwarded');
  deep(Buffer.from(JSON.parse(upstreamText(upstream, 2)).realtimeInput.audio.data, 'base64'), Buffer.alloc(2560, 9));

  client.sendJson({ type: 'Context', text: 'Board: second context' });
  await waitFor(() => upstream.messages.length === 4, 'second context update');
  ok(JSON.parse(upstreamText(upstream, 3)).contextUpdate.systemInstruction.parts[0].text.includes('Board: second context'));

  client.sendJson({ type: 'Context', text: 'Board: second context' });
  await sleep(30);
  eq(upstream.messages.length, 4);

  const huge = `Board: ${'q'.repeat(9000)}\u0000\u0007`;
  client.sendJson({ type: 'Context', text: huge });
  await waitFor(() => upstream.messages.length === 5, 'bounded context update');
  const bounded = JSON.parse(upstreamText(upstream, 4)).contextUpdate.systemInstruction.parts[0].text as string;
  ok(bounded.includes('Board: qqq'));
  ok(bounded.length <= 345 + 20 + MAX_CONTEXT_CHARS + 8, `bounded length ${bounded.length}`);
  ok(!bounded.includes('\u0000'));
  ok(Buffer.byteLength(upstreamText(upstream, 4), 'utf8') < 16 * 1024);

  client.sendJson({ type: 'Bogus' });
  const closed = await client.waitClose();
  eq(closed.code, 1008);
  ok(client.raw.every((text) => !text.includes(TEST_GEMINI_KEY)));
  eq(client.binary.length, 0);
});

test('gemini-live relay applies configured model ids, voices and the contextUpdate alternative', async () => {
  const rig = await startRelay({ gemini: { live: 'gemini-3.8-live', stt: 'gemini-3.5-transcribe-live', voice: 'Puck' } });
  const client = await openRelay(rig, '?model=gemini-live');
  const upstream = await waitFor(() => rig.upstreams[0], 'upstream connection');
  ok(upstream.url.includes(`live=${encodeURIComponent('gemini-3.8-live')}`));
  ok(upstream.url.includes('voice=Puck'));
  await waitFor(() => upstream.messages[0], 'setup message');
  const setup = JSON.parse(upstream.messages[0].text ?? '').setup;
  eq(setup.model, 'models/gemini-3.8-live');
  eq(setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Puck');
  upstream.socket.send(JSON.stringify({ setupComplete: {} }));
  await waitFor(() => client.messages.length === 1, 'setupComplete relayed');
  client.sendJson({ type: 'Context', text: 'Board: legacy live model' });
  await waitFor(() => upstream.messages.length === 2, 'clientContent update');
  const update = JSON.parse(upstreamText(upstream, 1));
  eq(update.contextUpdate, undefined);
  eq(update.clientContent.turnComplete, false);
  eq(update.clientContent.turns[0].role, 'user');
  ok(update.clientContent.turns[0].parts[0].text.includes('Board: legacy live model'));
  client.sendJson({ type: 'CloseStream' });
  await waitFor(() => upstream.messages.length === 3, 'stream end');
  deep(JSON.parse(upstreamText(upstream, 2)), { realtimeInput: { audioStreamEnd: true } });
  upstream.socket.send(JSON.stringify({ serverContent: { inputTranscription: { text: 'bye' }, generationComplete: true } }));
  const closed = await client.waitClose();
  eq(closed.code, 1000);

  const second = await startRelay({ gemini: { stt: 'gemini-3.5-transcribe-live' } });
  const sttClient = await openRelay(second, '?model=gemini-stt');
  const sttUpstream = await waitFor(() => second.upstreams[0], 'stt upstream');
  ok(sttUpstream.url.includes(`stt=${encodeURIComponent('gemini-3.5-transcribe-live')}`));
  await waitFor(() => sttUpstream.messages[0], 'stt setup message');
  eq(JSON.parse(sttUpstream.messages[0].text ?? '').setup.model, 'models/gemini-3.5-transcribe-live');
  sttClient.socket.close();
});

function upgradeStatus(rig: RelayRig, query: string, options: { protocol?: string | null; origin?: string | null }): Promise<number> {
  return new Promise((resolve) => {
    const origin = options.origin === undefined ? `http://127.0.0.1:${rig.port}` : options.origin;
    const headers: Record<string, string> = {};
    if (origin !== null) headers.Origin = origin;
    const protocols = options.protocol === undefined ? 'spoke-pcm-v1' : options.protocol;
    const url = `ws://127.0.0.1:${rig.port}/__spoke/speech${query}`;
    const socket = protocols === null ? new NodeWs(url, { headers }) : new NodeWs(url, protocols, { headers });
    socket.on('error', () => undefined);
    socket.once('unexpected-response', (_req, res) => {
      resolve(res.statusCode ?? 0);
      socket.terminate();
    });
    socket.once('open', () => resolve(101));
  });
}

function upstreamText(upstream: UpstreamRecord, index: number): string {
  return upstream.messages[index]?.text ?? '';
}

test('gemini relay rejects invalid frames, overflows, upstream errors and missing keys without leaking credentials', async () => {
  const rig = await startRelay();
  const badFrame = await openRelay(rig, '?model=gemini-live');
  await waitFor(() => rig.upstreams[0], 'upstream');
  badFrame.socket.send(Buffer.alloc(100), { binary: true });
  eq((await badFrame.waitClose()).code, 1003);

  const overflow = await openRelay(rig, '?model=gemini-stt');
  const overflowUpstream = await waitFor(() => rig.upstreams[1], 'second upstream');
  await waitFor(() => overflowUpstream.messages[0], 'setup');
  for (let i = 0; i < 25; i += 1) overflow.sendFrame();
  overflow.sendFrame();
  eq((await overflow.waitClose()).code, 1013);

  const errorCase = await openRelay(rig, '?model=gemini-live');
  const errorUpstream = await waitFor(() => rig.upstreams[2], 'third upstream');
  await waitFor(() => errorUpstream.messages[0], 'setup');
  errorUpstream.socket.send(JSON.stringify({ setupComplete: {} }));
  await waitFor(() => errorCase.messages.length === 1, 'setupComplete');
  errorUpstream.socket.send(JSON.stringify({ error: { code: 403, message: `API key ${TEST_GEMINI_KEY} rejected` } }));
  const errorClose = await errorCase.waitClose();
  eq(errorClose.code, 1011);
  ok(errorCase.raw.every((text) => !text.includes(TEST_GEMINI_KEY)));
  ok(errorCase.raw.every((text) => !text.includes('rejected')));

  const silent = await startRelay({ key: async () => undefined });
  const noKey = await openRelay(silent, '?model=gemini-live');
  eq((await noKey.waitClose()).code, 1011);
  eq(silent.upstreams.length, 0);
  eq(silent.keyCalls.length, 0);
});

test('deepgram flux and nova-3 relays keep their upstream contracts and credentials stay server-side', async () => {
  const rig = await startRelay();
  for (const [index, model] of (['flux', 'nova-3'] as const).entries()) {
    const client = await openRelay(rig, `?model=${model}`);
    const upstream = await waitFor(() => rig.upstreams[index], `${model} upstream`);
    ok(upstream.url.includes(`model=${model}`));
    ok(upstream.url.includes(`key=${encodeURIComponent(TEST_DEEPGRAM_KEY)}`));
    eq(upstream.headers.authorization, `Token ${TEST_DEEPGRAM_KEY}`);
    const frame = Buffer.alloc(2560, index + 1);
    client.sendFrame(frame);
    await waitFor(() => upstream.messages.length === 1, `${model} frame`);
    deep(upstream.messages[0].binary, frame);
    eq(upstream.messages[0].text, null);
    upstream.socket.send(JSON.stringify({ type: 'Results', is_final: true, channel: { alternatives: [{ transcript: `hi ${model}` }] } }));
    await waitFor(() => client.messages.length === 1, `${model} results`);
    ok(JSON.stringify(client.messages[0]).includes(`hi ${model}`));
    client.sendJson({ type: 'Context', text: 'not allowed for deepgram' });
    eq((await client.waitClose()).code, 1008);
    upstream.socket.close(1000);
    ok(client.raw.every((text) => !text.includes(TEST_DEEPGRAM_KEY)));
    deep(rig.keyCalls.slice(0, index + 1), Array(index + 1).fill('deepgram'));
  }
  deep(rig.keyCalls, ['deepgram', 'deepgram']);
});

test('deepgram relay completes CloseStream and treats upstream 1000 as a clean end', async () => {
  const rig = await startRelay();
  const client = await openRelay(rig, '?model=flux');
  const upstream = await waitFor(() => rig.upstreams[0], 'upstream');
  await waitFor(() => rig.upstreams[0].messages.length === 0, 'idle');
  await sleep(20);
  client.sendJson({ type: 'CloseStream' });
  await waitFor(() => upstream.messages.length === 1, 'close stream');
  deep(JSON.parse(upstreamText(upstream, 0)), { type: 'CloseStream' });
  upstream.socket.close(1000);
  const closed = await client.waitClose();
  eq(closed.code, 1000);
  eq(closed.reason, 'done');
});

test('guarded upgrades route local models to localVoice without provider keys', async () => {
  const rig = await startRelay();
  for (const model of ['moonshine', 'whisper', 'parakeet'] as const) {
    const client = await openRelay(rig, `?model=${model}`);
    const entry = await waitFor(() => rig.localCalls.find((call) => call.model === model), `${model} local call`);
    client.sendJson({ type: 'CloseStream' });
    await waitFor(() => client.messages.length === 2, `${model} results`);
    deep(client.messages[0], { type: 'TurnInfo', event: 'Update', turn_index: 0, transcript: `local ${model}` });
    deep(client.messages[1], { type: 'TurnInfo', event: 'EndOfTurn', turn_index: 0, transcript: `local ${model}` });
    eq((await client.waitClose()).code, 1000);
    eq(entry.closed, true);
  }
  deep(rig.keyCalls, []);
  eq(rig.upstreams.length, 0);
  eq(rig.localCalls.length, 3);
});

test('speech upgrades reject bad origin, missing subprotocol and unknown models before routing', async () => {
  const rig = await startRelay();
  const statuses = [
    await upgradeStatus(rig, '?model=moonshine', { origin: 'http://evil.example' }),
    await upgradeStatus(rig, '?model=gemini-live', { origin: null }),
    await upgradeStatus(rig, '?model=unknown', {}),
    await upgradeStatus(rig, '?model=moonshine', { protocol: null }),
    await upgradeStatus(rig, '?model=gemini-live', { protocol: 'other' }),
    await upgradeStatus(rig, '?model=flux', { origin: `http://localhost:${rig.port}` }),
  ];
  deep(statuses, [403, 403, 400, 400, 400, 403]);
  eq(rig.localCalls.length, 0);
  eq(rig.upstreams.length, 0);
  eq(rig.keyCalls.length, 0);
});

function rawRequest(port: number, options: { method?: string; path: string; headers?: Record<string, string> }): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: '127.0.0.1', port, method: options.method ?? 'GET', path: options.path, headers: { Host: `127.0.0.1:${port}`, ...options.headers } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

test('GET /__spoke/local-voice returns the availability object only to the same host', async () => {
  const rig = await startRelay();
  const ok = await rawRequest(rig.port, { path: '/__spoke/local-voice', headers: { Origin: `http://127.0.0.1:${rig.port}` } });
  eq(ok.status, 200);
  deep(JSON.parse(ok.body), rig.availability);
  eq(ok.headers['content-type'], 'application/json; charset=utf-8');
  eq(ok.headers['cache-control'], 'no-store');
  eq(ok.headers['x-content-type-options'], 'nosniff');
  eq(ok.headers['access-control-allow-origin'], undefined);

  const sameOriginNoHeader = await rawRequest(rig.port, { path: '/__spoke/local-voice' });
  eq(sameOriginNoHeader.status, 200);
  deep(JSON.parse(sameOriginNoHeader.body), rig.availability);

  const crossOrigin = await rawRequest(rig.port, { path: '/__spoke/local-voice', headers: { Origin: 'http://evil.example' } });
  eq(crossOrigin.status, 403);
  const otherPort = await rawRequest(rig.port, { path: '/__spoke/local-voice', headers: { Origin: 'http://127.0.0.1:1' } });
  eq(otherPort.status, 403);
  const crossSite = await rawRequest(rig.port, { path: '/__spoke/local-voice', headers: { 'Sec-Fetch-Site': 'cross-site' } });
  eq(crossSite.status, 403);
  const remoteHost = await rawRequest(rig.port, { path: '/__spoke/local-voice', headers: { Host: '192.168.1.20:5173' } });
  eq(remoteHost.status, 403);
  const post = await rawRequest(rig.port, { method: 'POST', path: '/__spoke/local-voice' });
  eq(post.status, 405);
  eq(post.headers.allow, 'GET, HEAD');
  const other = await rawRequest(rig.port, { path: '/__spoke/elsewhere' });
  eq(other.status, 404);

  const failing = await startRelay({ local: { handleLocal: () => undefined, localAvailability: async () => { throw new Error('no local voice'); } } });
  const unavailable = await rawRequest(failing.port, { path: '/__spoke/local-voice' });
  eq(unavailable.status, 503);
});

test('relay keeps pending frames bounded before the upstream opens', async () => {
  const keyGate: { release?: (value: string | undefined) => void } = {};
  const rig = await startRelay({
    key: () => new Promise<string | undefined>((resolve) => { keyGate.release = resolve; }),
  });
  const client = await openRelay(rig, '?model=gemini-live');
  for (let i = 0; i < 25; i += 1) client.sendFrame();
  eq(client.closes.length, 0);
  client.sendFrame();
  eq((await client.waitClose()).code, 1013);
  keyGate.release?.(TEST_GEMINI_KEY);
  await sleep(20);
  eq(rig.upstreams.length, 0);
});

test('plugin attaches to preview servers as well and does not double attach', async () => {
  const rig = await startRelay();
  const preview = await openRelay(rig, '?model=parakeet');
  await waitFor(() => rig.localCalls.length === 1, 'local call');
  preview.socket.close();
  const plugin = speechPlugin({ local: { handleLocal: () => undefined, localAvailability: async () => ({}) } });
  eq(plugin.name, 'spoke-speech-proxy');
  ok(typeof plugin.configurePreviewServer === 'function');
  const used: unknown[] = [];
  const noopServer = { httpServer: null, middlewares: { use: (fn: unknown) => used.push(fn) } };
  (plugin.configurePreviewServer as unknown as (server: unknown) => void)(noopServer);
  eq(used.length, 1);
});
