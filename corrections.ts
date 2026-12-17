import type { Patch } from "./inference.ts";
import type { Item } from "./model.ts";
import type { Placement, StudioPlan, StudioRequest } from "./studio.ts";

type AddPatch = Extract<Patch, { op: "add" }>;
type EditPatch = Extract<Patch, { op: "edit" }>;

const STOP = new Set([
  "a", "an", "the", "to", "of", "for", "and", "or", "with", "on", "in", "at", "by", "from",
  "is", "are", "am", "be", "been", "being", "was", "were", "it", "its", "this", "that",
  "these", "those", "them", "they", "their", "there", "we", "i", "you", "your", "our", "my",
  "me", "us", "he", "she", "his", "her", "own", "should", "must", "will", "would", "can",
  "could", "may", "might", "shall", "do", "does", "did", "done", "as", "only", "also", "just",
  "please", "now", "so", "if", "then", "than", "but", "not", "no", "have", "has", "had",
  "about", "into", "over", "after", "before", "up", "out", "off", "again", "very", "really",
  "like", "what", "which", "who", "how", "why", "when", "where", "all", "any", "some", "more",
]);

const NOUN = "(?:one|card|node|item|thought|box|note|idea|entry|point|bubble|text|element|block|tile|sticky|label)";

const DEMON_RE = new RegExp(
  "^(?:(?:this|that)(?:\\s+" + NOUN + ")?|it|the\\s+(?:(?:currently\\s+)?selected\\s+" + NOUN + "|one(?:\\s+(?:i|you)\\s+(?:selected|picked|chose|highlighted))?))$",
  "i",
);

const PREFIX_CUES = [
  "on second thought", "change of plan", "scratch that", "hold on", "i mean", "i meant", "correction",
  "go ahead and", "make sure you", "make sure to", "i want you to", "i would like you to", "i'd like you to",
  "i need you to", "i want to", "i would like to", "i'd like to", "i need to", "could you", "would you",
  "will you", "can you", "can u", "let us", "let's", "lets", "please", "kindly", "actually", "sorry", "oops",
  "nope", "wait", "no", "um", "uh", "hmm", "okay", "ok", "right", "well", "so", "and", "then",
  "just", "now", "hey", "spoke", "instead", "rather",
];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const PREFIX_RE = new RegExp(
  "^(?:" + PREFIX_CUES.map(escapeRegExp).join("|") + ")\\b[\\s,;:.!\\-\\u2013\\u2014\\u2026]*",
  "i",
);

const NEGATION_RE =
  /\b(?:not|never|without|except|nor|neither|instead of|rather than|don'?t|doesn'?t|didn'?t|won'?t|can'?t|cannot|shouldn'?t|wouldn'?t|isn'?t|aren'?t)\b/i;

const ADDITIVE_RE = new RegExp(
  [
    "\\b(?:and|plus|also|then)\\s+(?:also\\s+)?(?:add|create|insert|make|put|keep|connect|link|delete|remove|reject|defer|disconnect|drop|rename|replace|edit)\\b",
    "\\b(?:another|additional|extra)\\s+(?:card|node|item|one|thought|note|box|bubble)\\b",
    "(?:\\b(?:too|also|as well|in addition|plus|another|aswell))\\s*$",
  ].join("|"),
  "i",
);

const TRAILING_FILLER = /\s+(?:instead|please|now|thanks|thank you|ok|okay|right|for me)$/i;

function normKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => (token.length > 3 && token.endsWith("s") && !token.endsWith("ss") && !token.endsWith("us") ? token.slice(0, -1) : token))
    .filter((token) => !STOP.has(token))
    .join(" ");
}

function cleanContent(raw: string): string {
  let text = raw.replace(/\s+/g, " ").trim();
  text = text.replace(/^["'“”‘’]+/, "").replace(/["'“”‘’]+$/, "").trim();
  text = text.replace(/[.!?,;:]+$/g, "").trim();
  for (;;) {
    const next = text.replace(TRAILING_FILLER, "").replace(/[.!?,;:]+$/g, "").trim();
    if (next === text) break;
    text = next;
  }
  return text;
}

function normAddText(text: string): string {
  let value = text.replace(/\s+/g, " ").trim();
  for (;;) {
    const next = value.replace(/\s+(?:instead|please|thanks|thank you|ok|okay)$/i, "").replace(/[.!?,;:]+$/g, "").trim();
    if (next === value) break;
    value = next;
  }
  return normKey(value);
}

function objectMatches(obj: string, selected: Item, items: Item[]): boolean {
  const phrase = obj.replace(/\s+/g, " ").trim();
  if (!phrase) return false;
  if (DEMON_RE.test(phrase)) return true;
  const key = normKey(phrase);
  if (!key || key.split(" ").length < 2) return false;
  if (key !== normKey(selected.text)) return false;
  return !items.some((item) => item.id !== selected.id && item.status !== "rejected" && normKey(item.text) === key);
}

function parseCorrection(speech: string, selected: Item, items: Item[]): string[] | null {
  const flat = (speech ?? "").replace(/\s+/g, " ").trim();
  if (!flat || /\?\s*$/.test(flat)) return null;
  let rest = flat.replace(/[.!;]+$/g, "").trim();
  if (!rest) return null;
  for (;;) {
    const cue = PREFIX_RE.exec(rest);
    if (!cue) break;
    rest = rest.slice(cue[0].length).trim();
  }
  if (!rest) return null;
  let obj = "";
  let rawContent = "";
  let family = "";
  let match: RegExpExecArray | null;
  if ((match = /^replace\s+(.+?)\s+(?:with|by)\s+(.+)$/i.exec(rest))) {
    obj = match[1];
    rawContent = match[2];
  } else if ((match = /^swap\s+(.+?)\s+(?:for|with)\s+(.+)$/i.exec(rest))) {
    obj = match[1];
    rawContent = match[2];
  } else if ((match = /^rename\s+(.+?)\s+(?:to|as)\s+(.+)$/i.exec(rest))) {
    obj = match[1];
    rawContent = match[2];
  } else if ((match = /^make\s+(.+?)\s+(?:say|read)\s+(.+)$/i.exec(rest))) {
    obj = match[1];
    rawContent = match[2];
  } else if ((match = /^(?:make|turn)\s+(.+?)\s+into\s+(.+)$/i.exec(rest))) {
    obj = match[1];
    rawContent = match[2];
  } else if ((match = /^have\s+(.+?)\s+(?:say|read)\s+(.+)$/i.exec(rest))) {
    obj = match[1];
    rawContent = match[2];
  } else if ((match = /^(?:change|edit|update|modify|alter|reword|rephrase|rewrite|fix|correct)\s+(.+?)\s+(?:into|to|as)\s+(.+)$/i.exec(rest))) {
    obj = match[1];
    rawContent = match[2];
    family = "change";
  } else if ((match = /^(.+?)\s+should\s+(?:say|read)\s+(.+)$/i.exec(rest))) {
    obj = match[1];
    rawContent = match[2];
  } else {
    return null;
  }
  if (!objectMatches(obj, selected, items)) return null;
  const raw = cleanContent(rawContent);
  if (!raw) return null;
  const variants = [raw];
  if (family === "change") {
    const stripped = cleanContent(rawContent.replace(/^\s*(?:say|read)\s+/i, ""));
    if (stripped && stripped !== raw) variants.push(stripped);
  }
  const keys: string[] = [];
  for (const variant of variants) {
    if (DEMON_RE.test(variant)) continue;
    if (NEGATION_RE.test(variant)) continue;
    if (ADDITIVE_RE.test(variant)) continue;
    const key = normKey(variant);
    if (!key || keys.includes(key)) continue;
    keys.push(key);
  }
  return keys.length ? keys : null;
}

export function reconcileCorrections(request: StudioRequest, plan: StudioPlan): StudioPlan {
  if (!request || !plan || !Array.isArray(plan.patches) || !Array.isArray(plan.layout)) return plan;
  const items = request.board?.items ?? [];
  if (!Array.isArray(request.selected) || request.selected.length !== 1) return plan;
  const selectedId = request.selected[0];
  const selected = items.find((item) => item.id === selectedId);
  if (!selected || selected.status === "rejected") return plan;
  const keys = parseCorrection(request.text, selected, items);
  if (!keys) return plan;
  const adds = plan.patches.filter((patch): patch is AddPatch => patch.op === "add");
  if (adds.length !== 1) return plan;
  const add = adds[0];
  if (typeof add.text !== "string") return plan;
  if (add.status === "rejected" || add.status === "deferred") return plan;
  const addKey = normAddText(add.text);
  if (!addKey || !keys.includes(addKey)) return plan;
  const ref =
    typeof add.ref === "string" && add.ref.length > 0 && add.ref !== selectedId && !items.some((item) => item.id === add.ref)
      ? add.ref
      : null;
  const rewritten: Patch[] = [];
  for (const patch of plan.patches) {
    if (patch === add) {
      const edit: EditPatch = { op: "edit", id: selectedId, text: add.text.trim() };
      if (add.kind !== undefined) edit.kind = add.kind;
      if (add.status !== undefined) edit.status = add.status;
      rewritten.push(edit);
      continue;
    }
    switch (patch.op) {
      case "reject":
      case "defer": {
        if (patch.id === selectedId) continue;
        return plan;
      }
      case "edit":
        return plan;
      case "connect": {
        const from = ref !== null && patch.from === ref ? selectedId : patch.from;
        const to = ref !== null && patch.to === ref ? selectedId : patch.to;
        if (from === to) continue;
        rewritten.push(from === patch.from && to === patch.to ? patch : { ...patch, from, to });
        continue;
      }
      case "disconnect": {
        if (ref !== null && (patch.from === ref || patch.to === ref)) continue;
        rewritten.push(patch);
        continue;
      }
      case "question":
      case "decision": {
        if (patch.id === undefined) return plan;
        if (patch.id === selectedId) return plan;
        if (ref !== null && patch.id === ref) return plan;
        rewritten.push(patch);
        continue;
      }
      case "group":
      case "supersede":
        return plan;
      default:
        return plan;
    }
  }
  const layout: Placement[] = [];
  const slot = new Map<string, number>();
  for (const placement of plan.layout) {
    const id = ref !== null && placement.id === ref ? selectedId : placement.id;
    const copy: Placement = id === placement.id ? { ...placement } : { ...placement, id };
    const at = slot.get(id);
    if (at === undefined) {
      slot.set(id, layout.length);
      layout.push(copy);
    } else {
      layout[at] = { ...layout[at], ...copy, id };
    }
  }
  return { patches: rewritten, layout, insight: plan.insight, confidence: plan.confidence };
}
