import type { Patch } from './inference.ts';
import type { StudioPlan } from './studio.ts';

export const conceptGuidance = [
  'For ordinary conversation, capture concepts, not sentences. Use kind "goal" for the core product promise, not a generic root. If it changes, edit its id. Do not repeat it as a decision.',
  'Use {"op":"fields","subject":"Trip overview","fields":["Destination","Departure time","Platform"],"status":"accepted","ref":"n1"} for several stated properties of ONE thing. This creates ONE editable feature. Use only fields with the same commitment. Put uncertain fields in a separate proposed feature, never inside an accepted list. Independent actions, constraints, links, and explicitly separate items stay separate.',
  'To revise that feature use {"op":"fields","id":"i3","subject":"Trip overview","fields":["Destination","Arrival time","Platform"]}. Supply the complete updated list, keeping unchanged fields. A revision retains the current approval status. Keep proposed changes separate. Never use a visual or an edge to store a required field.',
  'Use {"op":"evidence","text":"Traveler missed a connection last week"} for a personal example or supporting observation. It goes to considerations only, not summary, decisions, or requirements. A turn can contain both evidence and a separate explicit product request. Do not invent either.',
  'Hesitation is not approval. Correct names or prices in place. Keep an explicit negative constraint. Return layout:[] for ordinary notes.',
].join('\n');

const shortText = { type: 'string', minLength: 1, maxLength: 64 };
export const conceptSchemas = [
  {
    type: 'object', additionalProperties: false, required: ['op', 'subject', 'fields'],
    properties: {
      op: { type: 'string', enum: ['fields'] }, subject: shortText,
      fields: { type: 'array', minItems: 1, maxItems: 12, items: shortText },
      status: { type: 'string', enum: ['accepted', 'proposed', 'open', 'deferred'] },
      id: { type: 'string', minLength: 1, maxLength: 120 }, ref: shortText,
    },
  },
  {
    type: 'object', additionalProperties: false, required: ['op', 'text'],
    properties: { op: { type: 'string', enum: ['evidence'] }, text: { type: 'string', minLength: 1, maxLength: 400 } },
  },
];

function phrase(value: unknown, limit = 64) {
  if (typeof value !== 'string') throw new Error('invalid_concept');
  const text = value.trim().replace(/\s+/g, ' ');
  if (!text || text.length > limit) throw new Error('invalid_concept');
  return text;
}

function conceptText(subject: string, fields: string[]) {
  const unique = [...new Set(fields)];
  return `${subject}: ${unique.join('; ')}`;
}

export function readConcept(raw: unknown, evidence: string[]): unknown[] {
  if (!raw || typeof raw !== 'object') return [raw];
  const entry = raw as Record<string, unknown>;
  if (entry.op === 'evidence') {
    evidence.push(phrase(entry.text, 400));
    return [];
  }
  if (entry.op !== 'fields') return [raw];
  if (!Array.isArray(entry.fields) || !entry.fields.length || entry.fields.length > 12) throw new Error('invalid_concept');
  const subject = phrase(entry.subject);
  const fields = entry.fields.map(value => phrase(value));
  const text = conceptText(subject, fields);
  if (text.length > 400 || /[:;]/.test(subject) || fields.some(value => value.includes(';'))) throw new Error('invalid_concept');
  if (entry.status !== undefined && (typeof entry.status !== 'string' ||
    !['accepted', 'open', 'proposed', 'deferred'].includes(entry.status))) throw new Error('invalid_concept');
  if (entry.ref !== undefined) phrase(entry.ref);
  const tentative = fields.filter(value => /\b(?:maybe|possibly|perhaps|might|undecided)\b|\?$/i.test(value));
  if (entry.id !== undefined) {
    if (entry.ref !== undefined || tentative.length || (entry.status && entry.status !== 'accepted')) throw new Error('invalid_concept');
    return [{ op: 'edit', id: entry.id, text }];
  }
  if (tentative.length && entry.status === 'accepted') {
    const certain = fields.filter(value => !tentative.includes(value));
    const proposed = { op: 'add', kind: 'feature', text: conceptText(subject, tentative), status: 'proposed' };
    if (!certain.length) return [{ ...proposed, ref: entry.ref }];
    return [{ op: 'add', kind: 'feature', text: conceptText(subject, certain), status: 'accepted', ref: entry.ref }, proposed];
  }
  return [{ op: 'add', kind: 'feature', text, status: entry.status ?? 'proposed', ref: entry.ref }];
}

export function fieldList(text: string) {
  const match = /^([^:;\n]{1,64}): (.+; .+)$/.exec(text);
  if (!match) return;
  const fields = match[2].split('; ');
  if (fields.length > 12 || fields.some(field => !field.trim() || field.length > 64)) return;
  return { subject: match[1], fields };
}

type Addition = Extract<Patch, { op: 'add' }>;

function repeatsField(line: string, text: string) {
  const normalize = (s: string) => s.toLowerCase().replace(/\bacross all\b/g, 'across').replace(/\s+/g, ' ').trim();
  return ` ${normalize(text)} `.includes(` ${normalize(line)} `);
}

export function compressFields(plan: StudioPlan, speech: string): StudioPlan {
  if (plan.patches.length < 2 || /\b(?:separate(?:ly)?|individual(?:ly)?|one per|each (?:as|on)|break (?:it|this) down)\b/i.test(speech)) return plan;
  const referenced = new Set<string>();
  for (const patch of plan.patches) {
    if ('id' in patch && patch.id) referenced.add(patch.id);
    if ('after' in patch && patch.after) referenced.add(patch.after);
    if ('from' in patch) referenced.add(patch.from);
    if ('to' in patch && patch.to) referenced.add(patch.to);
    if (patch.op === 'group') for (const id of patch.ids) referenced.add(id);
  }
  const groups = new Map<string, { subject: string; fields: string[]; members: Addition[] }>();
  for (const patch of plan.patches) {
    if (patch.op !== 'add' || patch.kind !== 'feature' || patch.status !== 'accepted' || patch.group || patch.after) continue;
    if (patch.ref && referenced.has(patch.ref)) continue;
    const match = /^(.{0,48}\b(?:dashboard|screen|panel|page|view|profile|form|summary|overview|report|table|receipt)) (?:shows|displays|lists|contains) ([^;?!]{1,64})$/i.exec(patch.text);
    if (!match || /\b(?:maybe|might|possibly|optional|not|never|without|must|only|unless|requires?|before|after)\b/i.test(patch.text)) continue;
    const [, subject, field] = match;
    const visual = plan.layout.find(row => row.id === patch.ref)?.visual;
    if (visual && (visual.shape !== 'card' || visual.paths?.length ||
      visual.lines?.some(line => !repeatsField(line, patch.text)))) continue;
    const key = subject.toLowerCase();
    const group = groups.get(key) ?? { subject, fields: [], members: [] };
    group.members.push(patch);
    group.fields.push(field);
    groups.set(key, group);
  }
  const replacements = new Map<Patch, Patch[]>();
  const removed = new Set<string>();
  for (const { subject, fields, members } of groups.values()) {
    if (members.length < 2 || members.length > 12) continue;
    const text = conceptText(subject, fields);
    if (text.length > 400) continue;
    for (const member of members) {
      replacements.set(member, member === members[0] ? [{ ...member, text }] : []);
      if (member.ref) removed.add(member.ref);
    }
  }
  if (!replacements.size) return plan;
  return { ...plan, patches: plan.patches.flatMap(p => replacements.get(p) ?? [p]), layout: plan.layout.filter(row => !removed.has(row.id)) };
}
