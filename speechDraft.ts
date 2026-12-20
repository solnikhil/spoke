import { localDraft } from './localDraft.ts'
import type { Board } from './model.ts'

export function speechSpellings(entries: string, context = '') {
  const terms = new Map<string, string>()
  for (const token of context.match(/\b[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z]+)?\b/g) ?? []) {
    if (token.length < 3 || token.length > 40) continue
    if (!/[a-z][A-Z]|^[A-Z]{3,}$|\.(?:js|ts|io)$/.test(token)) continue
    const spaced = token.replace(/([a-z])([A-Z])/g, '$1 $2').replace('.', ' ').toLowerCase()
    terms.set(token.toLowerCase(), token)
    if (spaced !== token.toLowerCase()) terms.set(spaced, token)
    if (/^[A-Z]{3,6}$/.test(token)) terms.set(token.toLowerCase().split('').join(' '), token)
    if (terms.size >= 100) break
  }
  for (const line of entries.split('\n')) {
    const [phrase, replacement] = line.split('=').map(part => part.trim())
    if (phrase && replacement) terms.set(phrase.toLowerCase(), replacement)
  }
  if (!terms.size) return (text: string) => text
  const patterns = [...terms.keys()].sort((a, b) => b.length - a.length)
    .map(phrase => phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const matcher = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${patterns.join('|')})(?![\\p{L}\\p{N}_])`, 'giu')
  return (text: string) => text.replace(matcher, match => terms.get(match.toLowerCase()) ?? match)
}

const revision = /\b(?:scratch (?:that|it)|cancel that|never ?mind|forget (?:that|it)|ignore that|disregard|undo|redo|hold on|wait|sorry|actually|oops|nope|no|not|instead|rather|correction|i (?:mean|meant)|don['’]?t|do not)\b/i
const stop = /(?:^|\s)(?:stop|cancel|scratch)[.!]*$/i
const unfinished = /^(?:(?:and|then|also|plus|next|please|um+|uh+|we|need|should|can|add|include|create|a|an|the)\b\s*)+$/i
const boundary = /[,;.!]\s+|\s+(?=then\b|(?:and|plus|also)\s+(?:add|include|create|we need)\b)/i

export function canPreviewSpeech(text: string): boolean {
  return Boolean(text.trim()) && !revision.test(text) && !stop.test(text.trim())
}

export function speechDraft(board: Board, caption: string, selected: string[]): Board | null {
  const text = caption.replace(/\s+/g, ' ').trim()
  if (text.length > 480 || !canPreviewSpeech(text)) return null
  if (/^(?:now |please )?(?:wireframe|draw|diagram|sketch)\b/i.test(text)) {
    return localDraft(board, text.replace(/(?:,|\s+then)\s*(?:and)?$/i, ''), selected)
  }

  const phrases = text.replace(/\band then\b/gi, 'then').split(boundary)
  while (phrases.length && unfinished.test(phrases[phrases.length - 1])) phrases.pop()
  if (phrases.length) {
    const last = phrases.length - 1
    phrases[last] = phrases[last].replace(/\s+(?:and|plus|also)$/i, '')
  }
  return localDraft(board, phrases.join('. '), selected)
}

const wordKey = (word: string) => word.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * Words the recognizer has rewritten while the phrase was still in progress ("letter" after "ladder") are the ones most
 * likely misheard. Returns the indices to flag in the next caption, carrying earlier flags forward.
 */
export function revisedWords(previous: string, next: string, marks: ReadonlySet<number>): Set<number> {
  const before = previous.split(/\s+/).filter(Boolean);
  const after = next.split(/\s+/).filter(Boolean);
  if (!after.length || !before.length) return new Set();
  const flagged = new Set([...marks].filter(index => index < after.length));
  const settled = after.length > before.length ? before.length : Math.min(before.length - 1, after.length);
  for (let index = 0; index < settled; index++) {
    const a = wordKey(before[index]), b = wordKey(after[index]);
    if (a && b && a !== b && !b.startsWith(a)) flagged.add(index);
  }
  return flagged;
}
