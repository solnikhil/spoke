import { parseStudioPlan } from "./studio.ts";
import type { StudioPlan } from "./studio.ts";

export const MAX_PARTIAL_CHARS = 100_000;
const MAX_PARTIAL_ENTRIES = 64;
const INCOMPLETE = -1;
const INVALID = -2;
const WS = " \t\n\r";
const ESCAPES = "\\\"/bfnrt";

type Scanned = { patches: string[]; layout: string[]; confidence: string | null };

function skipWs(s: string, i: number): number {
  while (i < s.length && WS.includes(s[i])) i++;
  return i;
}

function isDigit(c: string | undefined): boolean {
  return c !== undefined && c >= "0" && c <= "9";
}

function isHex(c: string | undefined): boolean {
  return c !== undefined && (isDigit(c) || (c >= "a" && c <= "f") || (c >= "A" && c <= "F"));
}

function scanString(s: string, i: number): number {
  i++;
  for (;;) {
    if (i >= s.length) return INCOMPLETE;
    const c = s[i];
    if (c === '"') return i + 1;
    if (c === "\\") {
      const e = s[i + 1];
      if (e === undefined) return INCOMPLETE;
      if (e === "u") {
        if (i + 6 > s.length) return INCOMPLETE;
        for (let k = i + 2; k < i + 6; k++) if (!isHex(s[k])) return INVALID;
        i += 6;
      } else if (ESCAPES.includes(e)) {
        i += 2;
      } else {
        return INVALID;
      }
      continue;
    }
    if (c < " ") return INVALID;
    i++;
  }
}

function endOfValue(s: string, i: number): number {
  const j = skipWs(s, i);
  if (j >= s.length) return INCOMPLETE;
  return s[j] === "," || s[j] === "}" || s[j] === "]" ? j : INVALID;
}

function scanNumber(s: string, i: number): number {
  if (s[i] === "-") i++;
  if (i >= s.length) return INCOMPLETE;
  if (s[i] === "0") {
    i++;
  } else if (s[i] >= "1" && s[i] <= "9") {
    while (isDigit(s[i])) i++;
  } else {
    return INVALID;
  }
  if (s[i] === ".") {
    i++;
    if (i >= s.length) return INCOMPLETE;
    if (!isDigit(s[i])) return INVALID;
    while (isDigit(s[i])) i++;
  }
  if (s[i] === "e" || s[i] === "E") {
    i++;
    if (s[i] === "+" || s[i] === "-") i++;
    if (i >= s.length) return INCOMPLETE;
    if (!isDigit(s[i])) return INVALID;
    while (isDigit(s[i])) i++;
  }
  return endOfValue(s, i);
}

function scanLiteral(s: string, i: number, word: string): number {
  for (let k = 0; k < word.length; k++) {
    if (i + k >= s.length) return INCOMPLETE;
    if (s[i + k] !== word[k]) return INVALID;
  }
  return endOfValue(s, i + word.length);
}

function parseValue(s: string, i: number): number {
  i = skipWs(s, i);
  if (i >= s.length) return INCOMPLETE;
  const c = s[i];
  if (c === '"') return scanString(s, i);
  if (c === "{") return scanObject(s, i);
  if (c === "[") return scanArray(s, i);
  if (c === "-" || isDigit(c)) return scanNumber(s, i);
  if (c === "t") return scanLiteral(s, i, "true");
  if (c === "f") return scanLiteral(s, i, "false");
  if (c === "n") return scanLiteral(s, i, "null");
  return INVALID;
}

function scanObject(s: string, i: number): number {
  i++;
  for (;;) {
    i = skipWs(s, i);
    if (i >= s.length) return INCOMPLETE;
    if (s[i] === "}") return i + 1;
    if (s[i] !== '"') return INVALID;
    const keyEnd = scanString(s, i);
    if (keyEnd < 0) return keyEnd;
    i = skipWs(s, keyEnd);
    if (i >= s.length) return INCOMPLETE;
    if (s[i] !== ":") return INVALID;
    const value = parseValue(s, i + 1);
    if (value < 0) return value;
    i = skipWs(s, value);
    if (i >= s.length) return INCOMPLETE;
    if (s[i] === ",") {
      i++;
      continue;
    }
    if (s[i] === "}") return i + 1;
    return INVALID;
  }
}

function scanArray(s: string, i: number): number {
  i++;
  for (;;) {
    i = skipWs(s, i);
    if (i >= s.length) return INCOMPLETE;
    if (s[i] === "]") return i + 1;
    const value = parseValue(s, i);
    if (value < 0) return value;
    i = skipWs(s, value);
    if (i >= s.length) return INCOMPLETE;
    if (s[i] === ",") {
      i++;
      continue;
    }
    if (s[i] === "]") return i + 1;
    return INVALID;
  }
}

function collectArray(s: string, i: number, into: string[]): number {
  i++;
  for (;;) {
    i = skipWs(s, i);
    if (i >= s.length) return INCOMPLETE;
    if (s[i] === "]") return i + 1;
    if (into.length >= MAX_PARTIAL_ENTRIES) return INCOMPLETE;
    const value = parseValue(s, i);
    if (value < 0) return value;
    into.push(s.slice(i, value));
    i = skipWs(s, value);
    if (i >= s.length) return INCOMPLETE;
    if (s[i] === ",") {
      i++;
      continue;
    }
    if (s[i] === "]") return i + 1;
    return INVALID;
  }
}

function scanTop(s: string, start: number): Scanned | null {
  const out: Scanned = { patches: [], layout: [], confidence: null };
  const seen = new Set<string>();
  let i = start + 1;
  for (;;) {
    i = skipWs(s, i);
    if (i >= s.length) return out;
    if (s[i] === "}") return out;
    if (s[i] !== '"') return null;
    const keyEnd = scanString(s, i);
    if (keyEnd === INVALID) return null;
    if (keyEnd === INCOMPLETE) return out;
    const key = s.slice(i, keyEnd);
    i = skipWs(s, keyEnd);
    if (i >= s.length) return out;
    if (s[i] !== ":") return null;
    i = skipWs(s, i + 1);
    if (i >= s.length) return out;
    const fresh = !seen.has(key);
    if (fresh && (key === '"patches"' || key === '"layout"')) {
      if (s[i] !== "[") return null;
      seen.add(key);
      const res = collectArray(s, i, key === '"patches"' ? out.patches : out.layout);
      if (res === INVALID) return null;
      if (res === INCOMPLETE) return out;
      i = res;
    } else {
      const res = parseValue(s, i);
      if (res === INVALID) return null;
      if (res === INCOMPLETE) return out;
      if (fresh) {
        seen.add(key);
        if (key === '"confidence"') out.confidence = s.slice(i, res).trim();
      }
      i = res;
    }
    i = skipWs(s, i);
    if (i >= s.length) return out;
    if (s[i] === ",") {
      i++;
      continue;
    }
    if (s[i] === "}") return out;
    return null;
  }
}

export function partialPlan(content: string): StudioPlan | null {
  if (typeof content !== "string" || content.length === 0 || content.length > MAX_PARTIAL_CHARS) return null;
  const start = content.indexOf("{");
  if (start < 0) return null;
  const scan = scanTop(content, start);
  if (!scan || (!scan.patches.length && !scan.layout.length)) return null;
  const members = [`"patches":[${scan.patches.join(",")}]`, `"layout":[${scan.layout.join(",")}]`];
  if (scan.confidence !== null) members.push(`"confidence":${scan.confidence}`);
  try {
    const plan = parseStudioPlan(`{${members.join(",")}}`);
    return plan.patches.length || plan.layout.length ? plan : null;
  } catch {
    return null;
  }
}
