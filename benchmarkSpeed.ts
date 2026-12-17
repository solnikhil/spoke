import type { Benchmark } from './benchmarkTypes.ts';
import type { StudioResult } from './studio.ts';

const TURNS = [
  'Add a card for the signup form.',
  'Add a card for the welcome email.',
  'Add a card for the first login.',
];

const targets = [/\b(sign[ -]?up|register|registration)\b/i, /\bwelcome\b.*\be-?mail\b/i, /\b(log[ -]?in|sign[ -]?in)\b/i];

const live = (result: StudioResult | undefined) => Array.isArray(result?.board?.items)
  ? result.board.items.filter(item => item?.status === 'accepted' && typeof item.text === 'string')
  : [];

const benchmark: Benchmark = {
  id: 'speed',
  turns: TURNS,
  assess(results) {
    const turns = targets.map((target, index) => {
      const previous = live(results?.[index - 1]);
      return live(results?.[index]).some(item => target.test(item.text) && !previous.some(old => old.id === item.id));
    });
    return {
      results: results?.length === TURNS.length,
      content: turns.every(Boolean),
      turn1: turns[0],
      turn2: turns[1],
      turn3: turns[2],
    };
  },
};

export default benchmark;

export function latencyStats(ms: number[]): {
  count: number;
  medianMs: number | null;
  p95Ms: number | null;
  maxMs: number | null;
} {
  const count = ms.length;
  if (count === 0) return { count: 0, medianMs: null, p95Ms: null, maxMs: null };
  const sorted = [...ms].sort((a, b) => a - b);
  const mid = Math.floor(count / 2);
  const medianMs = count % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const p95Ms = sorted[Math.ceil(0.95 * count) - 1];
  const maxMs = sorted[count - 1];
  return { count, medianMs, p95Ms, maxMs };
}
