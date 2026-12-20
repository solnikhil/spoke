import type { Board } from './model.ts';

export type ThinkingMode = 'listen' | 'brainstorm' | 'challenge' | 'architect' | 'design' | 'build';

export function inferIntent(text: string): ThinkingMode {
  const request = text.trim().replace(/^(?:(?:please|can you|could you|let's|just) )+/i, '');
  if (/^(?:challenge|critique|pressure.test|stress.test) (?:my|our|the|this|these)\b/i.test(request)) return 'challenge';
  if (/^(?:brainstorm|suggest alternatives|explore (?:ideas|options))\b/i.test(request)) return 'brainstorm';
  if (/^(?:wireframe|design (?:an? |the )?(?:[\w-]+ )?(?:screen|interface|page|flow|layout|view))\b/i.test(request) ||
    /^[^();]+\([^)]+\)\s*;\s*[^();]+\([^)]+\)/.test(request)) return 'design';
  if (/^(?:draw |map |diagram )?(?:the )?(?:system |backend )?architecture\b/i.test(request) ||
    /^[\w .-]+(?:\s*->\s*[\w .-]+){2,}$/i.test(request)) return 'architect';
  return 'listen';
}

const guidance: Record<ThinkingMode, string> = {
  listen: 'Capture only what the builder says. Stay silent: no unsolicited questions, suggestions or commentary.',
  brainstorm: 'Explore distinct alternatives to the current idea. Ask what would help the builder choose between them.',
  challenge: 'Identify a consequential assumption and ask what evidence could disprove it. Do not invent risks as facts.',
  architect: 'Clarify system boundaries, responsibilities and data flow. Ask about unknown dependencies instead of assuming a stack.',
  design: 'Explore the intended interaction, feedback and recovery states. Ask what someone needs to understand or do next.',
  build: 'Prepare a handoff using accepted scope only. Separate unresolved questions from testable acceptance criteria. Do not claim work was executed.',
};

export function modeGuidance(mode: ThinkingMode): string {
  return `${mode} mode: ${guidance[mode]} Ground responses in the board and the builder’s words. Keep suggestions proposed, never accepted. Do not reopen deferred, rejected or superseded items unless explicitly requested.`;
}

function key(text: string) {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function thinkingQuestions(board: Board, mode: ThinkingMode): string[] {
  if (mode === 'listen') return [];

  const seen = new Set([...board.items.map(item => item.text), ...(board.insight?.questions ?? [])].map(key));
  const inactive = new Set(board.items
    .filter(item => ['deferred', 'rejected', 'superseded'].includes(item.status))
    .map(item => key(item.text)));
  const subjects = board.items.filter(item =>
    (item.status === 'accepted' || (mode !== 'build' && item.status === 'proposed')) &&
    item.kind !== 'question' && !/\?\s*$/.test(item.text) && key(item.text) && !inactive.has(key(item.text))
  );
  const questions: string[] = [];
  const topics = new Set<string>();
  for (const item of subjects) {
    const name = key(item.text);
    if (topics.has(name)) continue;
    topics.add(name);
    const topic = `“${item.text.trim().replace(/\s+/g, ' ')}”`;
    const question = questions.length ? {
      brainstorm: `What could we simplify about ${topic}?`,
      challenge: `What would be the cost of leaving out ${topic}?`,
      architect: `Where should responsibility for ${topic} sit?`,
      design: `What feedback, if any, would help someone understand ${topic}?`,
      build: `What needs to be decided before work on ${topic} can start?`,
    }[mode] : {
      brainstorm: `What other approaches could we explore for ${topic}?`,
      challenge: `What evidence would make us reconsider ${topic}?`,
      architect: `What inputs or outputs, if any, would ${topic} need?`,
      design: `What should someone be able to see or do with ${topic}?`,
      build: `How could we verify that ${topic} works as intended?`,
    }[mode];
    const id = key(question);
    if (seen.has(id)) continue;
    seen.add(id);
    questions.push(question);
    if (questions.length === 2) break;
  }
  return questions;
}

export function modePrompt(mode: ThinkingMode, text: string): string {
  const subject = text.trim();
  if (mode === 'listen') return subject;
  const request = {
    brainstorm: 'Brainstorm alternatives',
    challenge: 'Critique the assumptions',
    architect: 'Diagram the system architecture',
    design: 'Sketch a wireframe',
    build: 'Prepare an implementation handoff',
  }[mode];
  return subject ? `${request}: ${subject}` : `${request} for the current board`;
}
