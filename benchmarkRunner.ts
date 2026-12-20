import { appendTurn, linkDecision, recallContext, type MemoryLink } from './projectMemory.ts';
import { hasInsight, parseStudioResponse, STUDIO_ENDPOINT, type StudioRequest, type StudioResult } from './studio.ts';
import type { Benchmark } from './benchmarkTypes.ts';
import { NEXUS_MODEL } from './benchmarkStress.ts';
import { readStudioStream } from './studioStream.ts';
import type { Board } from './model.ts';

export async function requestNexus(request: StudioRequest, preview?: (board: Board) => void): Promise<StudioResult> {
  const origin = 'http://127.0.0.1:5184';
  const signal = AbortSignal.timeout(65000);
  const response = await fetch(origin + STUDIO_ENDPOINT, {
    method: 'POST',
    redirect: 'error',
    headers: { origin, 'content-type': 'application/json', 'x-spoke-handoff': '1', accept: 'application/x-ndjson, application/json' },
    body: JSON.stringify(request),
    signal,
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const code = body?.error?.code;
    const detail = ['completion_truncated', 'invalid_model_output', 'provider_error', 'timeout', 'provider_unavailable'].includes(code) ? ` (${code})` : '';
    throw new Error(`Studio HTTP ${response.status}${detail}`);
  }
  if (response.headers.get('content-type')?.startsWith('application/x-ndjson')) {
    return readStudioStream(response, signal, board => preview?.(board));
  }
  return parseStudioResponse(await response.json());
}

// model is the model every turn must report for the run to count as complete. Live runs use Nexus; offline tests
// pass 'local' or their fixture model explicitly.
export async function evaluate(scenario: Benchmark, send: typeof requestNexus, model = NEXUS_MODEL) {
  const results: StudioResult[] = [];
  const transcript: { id: string; text: string; changed: boolean }[] = [];
  const timings: number[] = [];
  const firstPreviewMs: (number | null)[] = [];
  let memory: MemoryLink[] = [];
  let recent: string[] = [];
  let board = scenario.initial ?? { items: [], edges: [] };
  for (const text of scenario.turns) {
    const doc = { board, transcript, memory };
    const context = recallContext(doc, text, [], recent);
    const original = JSON.stringify([board.items, board.edges]);
    let first: number | null = null;
    const start = performance.now();
    const result = await send({ engine: 'nexus', text, board, context, selected: [], preview: false }, frame => {
      if (first === null && original !== JSON.stringify([frame.items, frame.edges])) first = Math.round(performance.now() - start);
    });
    firstPreviewMs.push(first);
    timings.push(Math.round(performance.now() - start));
    results.push(result);
    const changed = original !== JSON.stringify([result.board.items, result.board.edges]);
    const entry = { id: String(results.length), text, changed };
    if (changed) memory = linkDecision(doc, result.board, entry);
    transcript.push(entry);
    board = result.board;
    if (!hasInsight(result.insight) && !board.insight) recent = [];
    recent = appendTurn(recent, text, result.insight.summary);
  }
  return { id: scenario.id, checks: scenario.assess(results, model), firstPreviewMs, timings, results };
}
