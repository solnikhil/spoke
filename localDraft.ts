import { interpret } from './model.ts'
import type { Board, Edge, Item } from './model.ts'
import { applyPatches, type Patch } from './inference.ts'

const MAX_CHARS = 480
const MAX_NEW = 3

const FILLER = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'so', 'then', 'also', 'plus', 'too', 'to', 'of', 'for', 'with', 'without',
  'on', 'in', 'at', 'by', 'from', 'as', 'than', 'is', 'are', 'am', 'was', 'were', 'be', 'been', 'being', 'it', 'its',
  'this', 'that', 'these', 'those', 'them', 'they', 'their', 'there', 'here', 'we', 'i', 'you', 'your', 'our', 'my',
  'me', 'us', 'he', 'she', 'his', 'her', 'can', 'could', 'should', 'would', 'will', 'shall', 'must', 'may', 'might',
  'do', 'does', 'did', 'have', 'has', 'had', 'not', 'no', 'yes', 'yeah', 'yep', 'yup', 'ok', 'okay', 'right',
  'alright', 'well', 'like', 'just', 'really', 'very', 'actually', 'basically', 'literally', 'seriously', 'honestly',
  'anyway', 'anyways', 'please', 'now', 'um', 'uh', 'umm', 'uhh', 'uhm', 'er', 'erm', 'ah', 'ahh', 'eh', 'hmm', 'hm',
  'mm', 'mmm', 'oh', 'hey', 'hi', 'hello', 'thanks', 'thank', 'cool', 'nice', 'great', 'good', 'sure', 'fine', 'got',
  'think', 'guess', 'suppose', 'mean', 'know', 'kind', 'sort', 'add', 'adds', 'adding', 'include', 'includes',
  'including', 'let', 'lets', "let's", 'want', 'wants', 'need', 'needs', 'gonna', 'wanna', 'some', 'any', 'all',
  'more', 'one',
])

const DANGLING = new Set([
  'a', 'an', 'the', 'to', 'of', 'for', 'and', 'or', 'but', 'with', 'without', 'on', 'in', 'at', 'by', 'from', 'as',
  'than', 'is', 'are', 'am', 'was', 'were', 'be', 'been', 'being', 'can', 'could', 'should', 'would', 'will', 'shall',
  'must', 'may', 'might', 'do', 'does', 'did', 'have', 'has', 'had', 'that', 'which', 'who', 'whom', 'whose', 'where',
  'when', 'while', 'if', 'then', 'so', 'into', 'onto', 'via', 'using', 'per', 'about', 'like', 'its', 'their', 'our',
  'your', 'my', 'his', 'her', 'this', 'these', 'those', 'it', 'them', 'we', 'i', 'you', 'they', 'he', 'she', 'very',
  'really', 'more', 'most', 'such', 'both', 'either', 'neither', 'not', 'no', 'also', 'too', 'just',
])

const LEAD = /^(?:(?:and|also|then|so|plus|or|but|ok|okay|um+|uh+|well|now|please|just|right|alright)\b[\s,]*)+/i
const CUE = /(?:^|[\n,.;:!?]\s*)(?:wait|actually|sorry|hold on|scratch that|i mean|correction|no|nope|never ?mind|forget it|undo|redo)\b|\b(?:instead|rather|never ?mind|scratch that|disregard|ignore that|i mean|correction)\b|\s+(?:wait|sorry|hold on|scratch that|actually)\s+(?:add|no|not|make|change|remove|delete|use|put|let'?s|instead|include|create)\b/i
const HEDGE = /\b(?:maybe|perhaps|possibly|probably|might|could|would|i think|i guess|i suppose|kind of|sort of|not sure|wonder|wondering|should probably)\b/i
const QUESTION = /^(?:what|how|why|who|whom|whose|when|where|which|do|does|did|should|can|is|are|am|was|were|will|would|have|has|had|could|may|might)\b/i
const AMBIGUOUS = /^(?:please\s+|kindly\s+|can you\s+|could you\s+|would you\s+|will you\s+|go ahead and\s+|try to\s+|try and\s+)?(?:change|rename|move|delete|remove|edit|update|replace|rewrite|reword|shorten|fix|merge|combine|connect|disconnect|unlink|link|group|ungroup|regroup|join|split|swap|switch|turn|convert|set|put|mark|accept|reject|approve|confirm|defer|postpone|park|shelve|drop|ignore|forget|keep|clear|hide|show|zoom|focus|select|deselect|highlight|expand|collapse|undo|redo|stop|reset|cancel|trash|revert|restore|scroll|pan|fit|center|centre|label|tidy|arrange|align|rearrange|reorder|reorgani[sz]e|summari[sz]e|simplify|polish|tighten|clarify|refine|revise|adjust|tweak|alter|modify)\b/i
const META = /^(?:tell|explain|describe|give|list|write|draft|brainstorm|imagine|suggest|recommend|propose|come up with|generate|help|think|consider|review|plan|outline|rank|score|sort|prioriti[sz]e|organi[sz]e|categori[sz]e|compare|analy[sz]e|critique|evaluate|assess|estimate|calculate|translate|define|repeat|elaborate|continue|go on|keep going|say more|any ideas|ideas|thoughts|more)\b/i
const MAKE_EDIT =/^make\s+(?:it|them|this|that|these|those|the|our|my|your|him|her|more|less|bigger|smaller|shorter|longer|clearer|simpler|better|worse)\b/i
const NEGATED = /^(?:don'?t|do not|never|stop|avoid|no need)\b/i
const LETS = /^let'?s\s+(?!add\b|include\b)/i
const PRONOUN_ADD = /^(?:add|include|insert|put)\s+(?:it|that|this|them|these|those|him|her|the same|something|stuff|things|more|another|some|one|a few|a couple|the rest|everything|all)\b/i
const ARTIFACT = /^(?:add|adding|include|create|draw|insert|make|put)\s+(?:a\s+|an\s+|some\s+|another\s+|one\s+|more\s+|new\s+|the\s+)*(?:card|note|sticky|box|shape|arrow|line|edge|link|connection|connector|text|title|heading|label|section|column|row|table|frame|image|picture|photo|icon|diagram|chart|group|canvas|board|element|item|thing|dot|circle|rectangle|square|triangle|list|timeline|swimlane|divider|color|colour)(?:\s+(?:to|on|in|at|for|with|from|near|beside|above|below|under|next|and|or|of|that|which|here|there|now|please|called|named|saying|titled|between|into|onto|about)\b|\s*$)/i

function same(a: Item | Edge, b: Item | Edge): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

function wordsOf(text: string): string[] {
  return text.toLowerCase().replace(/[^a-z0-9'\s-]/g, ' ').split(/\s+/).filter(Boolean)
}

function acceptable(text: string): boolean {
  const last = wordsOf(text).pop()
  if (!last || DANGLING.has(last)) return false
  const cleaned = text.replace(LEAD, '').trim()
  const words = wordsOf(cleaned)
  if (words.length < 2) return false
  if (!words.some((w) => !FILLER.has(w))) return false
  const segments = text.split(/[\n;.!?]+|,\s*/).map((s) => s.trim()).filter(Boolean)
  for (const raw of segments) {
    const s = raw.replace(LEAD, '').trim()
    if (!s) continue
    if (QUESTION.test(s) || AMBIGUOUS.test(s) || META.test(s) || MAKE_EDIT.test(s) || NEGATED.test(s) || LETS.test(s) || PRONOUN_ADD.test(s) || ARTIFACT.test(s)) return false
  }
  return true
}

function validNew(item: Item, originals: Set<string>): boolean {
  if (originals.has(item.id)) return false
  if (item.status !== 'accepted' || item.kind === 'question') return false
  if (!item.text || !item.text.trim()) return false
  return [item.x, item.y, item.w, item.h].every((n) => typeof n === 'number' && Number.isFinite(n))
}

function diagramDraft(board: Board, speech: string, selected: string[]): Board | null {
  const [instruction, list] = speech.split(':')
  if (!list || speech.indexOf(':') !== speech.lastIndexOf(':')) return null
  const architecture = /\barchitecture\b/i.test(instruction)
  if (!architecture && !/\b(?:wireframe|screens|flow)\b/i.test(instruction)) return null
  const names = list.replace(/\.$/, '').split(/,|\s+then\s+/i).map(s => s.trim().replace(/^and\s+/i, ''))
  if (names.length < 2 || names.length > 6 || names.some(name =>
    !name || name.length > 50 || AMBIGUOUS.test(name) || NEGATED.test(name) || DANGLING.has(name.toLowerCase()))) return null
  const patches: Patch[] = names.map((text, i) => ({
    op: 'add', text, kind: 'feature', status: 'proposed', ref: `draft-${i}`,
    after: i === 0 ? selected[0] : `draft-${i - 1}`,
  }))
  if (!architecture) {
    for (let i = 1; i < names.length; i++) patches.push({ op: 'connect', from: `draft-${i - 1}`, to: `draft-${i}` })
  }
  const result = applyPatches(board, patches)
  if (result.items.length !== board.items.length + names.length) return null
  for (const item of result.items.slice(board.items.length)) {
    const label = item.text
    if (!architecture) item.visual = { shape: 'screen' }
    else if (/\b(database|db|store)\b/i.test(label)) item.visual = { shape: 'database' }
    else if (/\b(api|server|service|worker)\b/i.test(label)) item.visual = { shape: 'terminal' }
    else if (/\b(app|client|browser)\b/i.test(label)) item.visual = { shape: 'screen' }
    else item.visual = { shape: 'card' }
  }
  return result
}

export function localDraft(board: Board, text: string, selected: string[]): Board | null {
  if (typeof text !== 'string') return null
  const speech = text.replace(/\s+/g, ' ').trim()
    .replace(/^add a (?:card|note) for (?:the )?(?!(?:each|every|all|these|those|the)\b)(?=\w)/i, '')
  if (speech.length < 2 || speech.length > MAX_CHARS) return null
  if (/^(?:please )?use (?:the )?(?:first|second|third|last|other|selected|left|right) (?:one|item|option|card)\b/i.test(speech)) return null
  if (speech.includes('?') || /->|=>/.test(speech) || CUE.test(speech) || HEDGE.test(speech)) return null
  if (/^(?:now |please )?(?:wireframe|draw|diagram|sketch)\b/i.test(speech)) return diagramDraft(board, speech, selected)
  if (!acceptable(speech)) return null
  const subject = speech.replace(/^(?:please )?add (?!a |an |the )/i, '')
  const plain = !/[,;.]|\b(?:then|and|or)\b/i.test(subject) && acceptable(subject)
  const result = interpret(board, plain ? subject : speech, Array.isArray(selected) ? selected : [])
  if (result === board) return null
  const before = board.items.length
  if (result.items.length <= before) return null
  for (let i = 0; i < before; i++) if (!same(board.items[i], result.items[i])) return null
  const beforeEdges = board.edges.length
  if (result.edges.length < beforeEdges) return null
  for (let i = 0; i < beforeEdges; i++) if (!same(board.edges[i], result.edges[i])) return null
  const originals = new Set(board.items.map((i) => i.id))
  const added = result.items.slice(before)
  if (!added.every((i) => validNew(i, originals))) return null
  const fresh = added.slice(0, MAX_NEW)
  const freshIds = new Set(fresh.map((i) => i.id))
  const known = new Set([...originals, ...freshIds])
  const edges = result.edges.slice(beforeEdges).filter((e) => known.has(e.from) && known.has(e.to) && (freshIds.has(e.from) || freshIds.has(e.to)))
  return { items: [...result.items.slice(0, before), ...fresh], edges: [...result.edges.slice(0, beforeEdges), ...edges] }
}
