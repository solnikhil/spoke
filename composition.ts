import type { Board, Edge, Item } from './model.ts'

type Shape = NonNullable<Item['visual']>['shape']
type Detail = { title: string; lines: string[] }

const modes = {
  concept: /^(?:concept(?:ual)?|mind)[ -]?maps?\b/i,
  journey: /^(?:(?:user|customer|product|ux)[ -])?(?:journey(?:s| maps?)?|flows?)\b/i,
  wire: /^(?:(?:mobile|desktop|app|screen|low[ -]fi) )?wire[ -]?frames?\b/i,
  architecture: /^(?:(?:system|software|backend|technical|cloud|app|high[ -]level) )?architecture(?: diagram)?\b|^(?:component|system|data flow) diagram\b/i,
  er: /^(?:er[ -]?diagrams?|erd|entity[ -]relationship(?: diagram| model)?|(?:database |db )?schema|data model)\b/i,
  canvas: /^(?:business(?: model)?|lean) canvas\b/i,
  compare: /^(?:(?:side[ -]by[ -]side )?comparison(?: table| chart| matrix)?|decision matrix|compare)\b/i,
  roadmap: /^(?:(?:product|project|release) )?road[ -]?map\b/i,
  questions: /^(?:(?:unresolved|open|unanswered|outstanding) questions?|questions? (?:still )?(?:unresolved|open))\b/i,
}
type Mode = keyof typeof modes

function request(text: string) {
  if (text.length > 4000) return null
  const raw = text.trim().replace(/[’]/g, "'").replace(/[ \t]+/g, ' ').replace(/[.!]+$/, '')
    .replace(/^(?:(?:please|let's|(?:can|could|would|will) you|help me)[ ,]+)+/i, '')
  const conversion = raw.match(/^(?:turn|convert|organize|map|visualize) (this|these|them|(?:the )?(?:selection|selected(?: cards?| items?)?|board|these cards)) (?:into|as) /i)
  const verb = raw.match(/^(?:draw|create|make|build|sketch|design|generate|draft|propose|give me|show(?: me)?|map(?: out)?|visuali[sz]e|lay out|diagram|outline|add|list|collect|surface|i(?:'d like| want| need)) /i)
  const prefix = conversion?.[0] ?? verb?.[0] ?? ''
  const body = raw.slice(prefix.length).replace(/^(?:(?:a|an|the|our|my|new|simple|detailed|editable|visual|quick|all) )+/i, '')
  for (const mode of Object.keys(modes) as Mode[]) {
    const match = body.match(modes[mode])
    if (!match) continue
    let rest = body.slice(match[0].length).trim()
    if (/^(?:list|collect|surface) /i.test(prefix) && mode !== 'questions') return null
    if (/^add /i.test(prefix) && !rest) return null
    if (!prefix && !/^compare(?: |$)|^wireframe (?:the|a|our|my) /i.test(body) && !/^[:—-]/.test(rest)) return null
    if (/^(?:is|looks?|should|needs?|better|larger|smaller|bigger|red|blue|green|to|more|instead)\b/i.test(rest)) return null
    if (/\b(?:instead of|scratch that|never mind|don't|do not|and (?:then )?(?:draw|make|create|delete|rename|move|remove))\b/i.test(rest)) return null
    if (/^(?:make|show|add) (?:the|our|my) /i.test(raw) && rest && !/^(?:[:—-]|(?:of|about|around|for|on|showing|with|including|between|using|from|covering)\b)/i.test(rest)) return null
    rest = rest.replace(/^(?:[:—-]\s*|(?:of|about|around|for|on|showing|with|including|between|using|from|covering|the) )+/i, '').trim()
    if (/^(?:the )?(?:it|this|these|them|selection|selected(?: items?| cards?| notes?)?|these (?:cards|items)|board|our board|this board|everything)$/i.test(rest)) rest = ''
    const boardScope = /^(?:the )?board$/i.test(conversion?.[1] ?? '') || /^(?:the )?current board$/i.test(rest) || /\b(?:this|the|our) board$/i.test(raw)
    return { mode, rest: boardScope ? '' : rest, lean: /^lean /i.test(body), boardScope }
  }
  return null
}

const palette = ['#dbeafe', '#dcfce7', '#ffedd5', '#e0e7ff', '#f3e8ff']

function drawing(board: Board) {
  const items: Item[] = []
  const edges: Edge[] = []
  const used = new Set([...board.items, ...board.edges].map(entry => entry.id))
  let serial = 0
  function id(prefix: string) {
    let key: string
    do key = `composition-${prefix}-${++serial}`
    while (used.has(key))
    used.add(key)
    return key
  }
  const left = board.items.reduce((min, item) => Math.min(min, item.x), board.items[0]?.x ?? 0)
  const top = board.items.length ? board.items.reduce((max, item) => Math.max(max, item.y + item.h), -Infinity) + 144 : 0

  function node(text: string, x: number, y: number, shape: Shape, kind: string, lines: string[] = [], w = 248, h = 120, status = 'proposed') {
    const item: Item = {
      id: id('item'), text, x: left + x, y: top + y, w, h, kind, status,
      color: kind === 'question' ? '#fef9c3' : palette[items.length % palette.length],
      visual: { shape, lines },
    }
    items.push(item)
    return item
  }
  function connect(from: Item, to: Item, label: string) {
    if (from === to || edges.some(edge => edge.from === from.id && edge.to === to.id)) return
    const right = to.x > from.x
    edges.push({
      id: id('edge'), from: from.id, to: to.id, label,
      startPort: right ? 'right' : 'left', endPort: right ? 'left' : 'right',
    })
  }
  function finish(): Board | null {
    if (!items.length || items.length > 32 || items.some(i => !i.text.trim() || i.text.length > 240 || (i.visual?.lines?.length ?? 0) > 12)) return null
    return { ...board, items: [...board.items, ...items], edges: [...board.edges, ...edges] }
  }
  return { node, connect, finish }
}
type Drawing = ReturnType<typeof drawing>

function split(text: string, separator: RegExp) {
  return text.split(separator).map(part => part.trim().replace(/^(?:and |then |[-•] )/i, '')).filter(Boolean)
}

function list(text: string) {
  return split(text, /[,;\n+]|\s+(?:and|then|plus)\s+|(?:->|=>|→)/i)
}

function detail(text: string): Detail {
  const pair = text.match(/^(.+?)\s*(?:\(|\[|\{|:\s*| with | including )(.+?)[)\]}]?$/i)
  return pair ? { title: pair[1].trim(), lines: list(pair[2]) } : { title: text, lines: [] }
}

function sections(text: string) {
  if (/;|\n|->|=>|→/.test(text)) return split(text, /;|\n|->|=>|→/)
  if (/[({\[]/.test(text)) return split(text, /(?:,|\s+and\s+)(?![^()[\]{}]*[)\]}])/i)
  if (/\swith\s|:/i.test(text)) return split(text, /,\s*(?=[^,]+(?:\swith\s|:))/i)
  return list(text)
}

function concept(d: Drawing, text: string, source: string[]) {
  const parts = split(text, /\s+(?:with(?: branches for)?|including|covering|showing|around)\s+|:\s*|[—;]/i)
  const named = parts.length > 1
  const names = named ? parts.slice(1).flatMap(list) : list(text)
  const root = named ? parts[0] : names.length === 1 ? names.shift()! : 'Concept map'
  const branches = names.length ? names : source.filter(s => s !== root)
  if (!branches.length || branches.length > 16) return
  const rows = Math.ceil(branches.length / 2)
  const hub = d.node(root, 368, (rows - 1) * 86, 'card', 'goal')
  branches.forEach((name, i) => {
    const right = i < rows
    const y = right ? i * 172 : (i - rows) * 172 + (branches.length % 2) * 86
    const leaf = d.node(name, right ? 736 : 0, y, 'note', 'note')
    d.connect(hub, leaf, 'relates to')
  })
}

function compare(d: Drawing, text: string, source: string[]) {
  const [names, criteria] = text.replace(/ side[ -]by[ -]side$/i, '').split(/\s+(?:on|by|across|against criteria|in terms of|based on|for)\s+/i)
  const options = names && !/^(?:these|them|the selection|selected(?: cards)?)$/i.test(names)
    ? split(names, /[,;]|\s+(?:vs\.?|versus|or|and|with|against)\s+/i) : source
  if (options.length < 2 || options.length > 6) return
  const fields = list(criteria || '')
  const rows = [options.join(' | '), ...fields.map(field => [field, ...options.map(() => 'unknown')].join(' | '))]
  const w = 260 * options.length + 120 * (options.length - 1)
  d.node('Comparison', 0, 0, 'table', 'note', rows, w, 104 + 36 * rows.length)
  options.forEach((option, i) => d.node(option, 380 * i, 152 + 36 * rows.length, 'card', 'feature', [], 260))
}

function questions(d: Drawing, text: string, source: Item[], insight: string[]) {
  const fromBoard = source.filter(i => i.status === 'open' || (i.kind === 'question' && i.status === 'proposed')).map(i => i.text)
  const explicit = /\?/.test(text) ? split(text, /(?<=\?)\s*[,;]?\s*|\n/) : list(text).map(topic => `${topic}?`)
  const names = [...new Set(explicit.length ? explicit : [...fromBoard, ...insight])]
  if (!names.length) return
  const title = d.node('Unresolved questions', 0, 80 * (names.length - 1), 'card', 'note')
  names.forEach((name, i) => {
    const question = d.node(name, 388, 160 * i, 'note', 'question', [], 320, 120, 'open')
    d.connect(title, question, 'open')
  })
}

function canvas(d: Drawing, text: string, lean: boolean, source: string[]) {
  const labels = lean
    ? ['Problem', 'Solution', 'Key metrics', 'Unique value proposition', 'Unfair advantage']
    : ['Key partners', 'Key activities', 'Key resources', 'Value proposition', 'Customer relationships']
  labels.push('Channels', 'Customer segments', 'Cost structure', 'Revenue streams')
  const slots = [[0, 0, 1, 2], [1, 0, 1, 1], [1, 1, 1, 1], [2, 0, 1, 2], [3, 0, 1, 1],
    [3, 1, 1, 1], [4, 0, 1, 2], [0, 2, 2.5, 1], [2.5, 2, 2.5, 1]]
  const sections = labels.map((): string[] => [])
  const other: string[] = []
  const aliases = new Map([['value', 3], ['customers', 6], ['costs', 7], ['revenue', 8]])
  if (!lean) aliases.set('partners', 0).set('activities', 1).set('resources', 2)
  for (const part of text ? split(text, /[;\n]|,\s*(?=[^,]+:)|\s+with\s+/i) : source) {
    const { title, lines } = detail(part)
    const key = title.toLowerCase()
    const index = aliases.get(key) ?? labels.findIndex(label => label.toLowerCase() === key)
    if (index >= 0 && lines.length) sections[index].push(...lines)
    else other.push(part)
  }
  const height = Math.max(168, 92 + 26 * Math.max(...sections.map(s => s.length), other.length))
  if (other.length) d.node(lean ? 'Lean canvas' : 'Business model canvas', 0, 0, 'card', 'goal', other, 1300, height)
  labels.forEach((label, i) => {
    const [x, y, w, h] = slots[i]
    d.node(label, 268 * x, (height + 32) * (y + Number(!!other.length)), 'note', 'note', sections[i], 268 * w - 40, (height + 32) * h - 32)
  })
}

function sequence(d: Drawing, mode: 'wire' | 'journey' | 'roadmap', text: string, source: string[]) {
  const wire = mode === 'wire'
  if (wire) text = text.replace(/^[^:;]{1,80}\b(?:flow|screens|journey)\s*:\s*/i, '')
  const journey = mode === 'journey'
  const heading = text.match(/^([^,;:\n]+?)(?:\s+with (?:screens|steps|phases|stages)(?: for)?[: ]+|:\s+(?=[^;:]+(?:→|->|,| then )))/i)
  const title = heading && (!wire || /\bscreens\b|→|->/i.test(text)) && !/^(?:now|next|later|phase \w+|q\d)$/i.test(heading[1]) ? heading[1] : ''
  if (title && heading) text = text.slice(heading[0].length)
  const parts = !text ? source : journey
    ? list(text.replace(/\s+(?:to|through|via|followed by)\s+/gi, ' → '))
    : sections(text)
  if (!parts.length || (!wire && parts.length === 1)) return
  if (title) d.node(title, 0, 0, 'card', 'goal')
  const steps = parts.map(name => journey ? { title: name, lines: [] } : detail(name))
  const h = Math.max(wire ? 272 : 134, 98 + Math.max(...steps.map(s => s.lines.length)) * 30)
  let prior: Item | undefined
  for (const [i, step] of steps.entries()) {
    const actor = journey && i === 0 && /^(?:a |the )?[\w-]* ?(?:user|customer|visitor|guest|manager|admin|student|teacher|buyer|seller|patient|member)s?$/i.test(step.title)
    const shape = wire ? 'screen' : actor ? 'person' : 'card'
    const kind = wire ? 'feature' : actor ? 'actor' : journey && i !== steps.length - 1 ? 'action' : 'goal'
    const item = d.node(step.title, i * 388, title ? 176 : 0, shape, kind, step.lines, 272, h)
    if (prior) d.connect(prior, item, wire ? 'next' : 'then')
    prior = item
  }
}

function component(name: string): Shape {
  if (/\b(?:people|customers?|users?|visitors?|admins?)\b/i.test(name)) return 'person'
  if (/\b(?:db|database|storage|store|cache|bucket|warehouse|postgres(?:ql)?|redis|mysql|sqlite|mongodb|s3)\b/i.test(name)) return 'database'
  if (/\b(?:browser|client|frontend|front[ -]end|web|mobile|ios|android|app|ui|dashboard)\b/i.test(name)) return 'screen'
  return 'terminal'
}

function graph(d: Drawing, er: boolean, text: string, source: string[]) {
  const names = new Map<string, Detail>()
  const links: { from: string; to: string; label: string }[] = []
  const relation = /\s+(has many|has one|belongs to|owns|one[ -]to[ -]many|many[ -]to[ -]many|one[ -]to[ -]one|[1nm]:[1nm]|calls|writes to|reads from|sends to|feeds|connects to|publishes to|to|→)\s+/i
  const entries = !text ? source : split(text, /[;\n]/).flatMap(part =>
    /->|→|=>/.test(part) ? split(part, /,(?![^()[\]{}]*[)\]}])/) : sections(part))
  if (entries.length > 32) return
  for (const entry of entries) {
    const path = entry.replace(/->|→|=>/g, ' → ').split(relation)
    let prior = ''
    for (let i = 0; i < path.length; i += 2) {
      const data = detail(path[i].trim())
      const key = data.title.toLowerCase()
      if (!key) return
      if (!names.has(key) || data.lines.length) names.set(key, data)
      const label = path[i - 1]
      if (prior) links.push({ from: prior, to: key, label: label === '→' ? er ? 'related' : 'to' : label })
      prior = key
    }
  }
  const keys = [...names.keys()]
  if (keys.length < 2 || keys.length > 24) return
  const column = new Map<string, number>()
  if (links.length) {
    for (let pass = 0; pass < keys.length; pass++) {
      for (const { from, to } of links) column.set(to, Math.max(column.get(to) ?? 0, (column.get(from) ?? 0) + 1))
    }
    if (Math.max(...column.values()) >= keys.length) keys.forEach((key, i) => column.set(key, i))
  } else {
    const rank = (key: string) => ['person', 'screen', 'terminal', 'database'].indexOf(component(key))
    if (!er) keys.sort((a, b) => rank(a) - rank(b))
    keys.forEach((key, i) => column.set(key, er || component(key) === 'terminal' ? i : keys.findIndex(k => rank(k) === rank(key))))
    const layers = [...new Set(column.values())].map(x => keys.filter(key => column.get(key) === x))
    layers.slice(1).forEach((layer, i) => {
      const prior = layers[i]
      for (let j = 0; j < Math.max(prior.length, layer.length); j++) {
        links.push({ from: prior[j % prior.length], to: layer[j % layer.length], label: er ? 'relation?' : 'connects?' })
      }
    })
  }
  const columns = [...new Set(keys.map(k => column.get(k) ?? 0))].sort((a, b) => a - b)
  const groups = columns.map(x => keys.filter(k => (column.get(k) ?? 0) === x))
  const rows = Math.max(...groups.map(g => g.length))
  const height = Math.max(148, 100 + Math.max(...Array.from(names.values(), v => v.lines.length)) * 26)
  const nodes = new Map<string, Item>()
  groups.forEach((group, x) => group.forEach((key, row) => {
    const { title, lines } = names.get(key)!
    const shape = er ? 'database' : component(key)
    const y = (row + (rows - group.length) / 2) * (height + 56)
    nodes.set(key, d.node(title, x * 424, y, shape, shape === 'person' ? 'actor' : 'feature', lines, 268, height))
  }))
  for (const { from, to, label } of links) d.connect(nodes.get(from)!, nodes.get(to)!, label)
}

export function compose(board: Board, text: string, selected: string[]): Board | null {
  const intent = request(text)
  if (!intent) return null
  const { mode, rest, lean, boardScope } = intent
  const selection = !boardScope && selected.length > 0
  const active = board.items.filter(item => (!selection || selected.includes(item.id)) && ['accepted', 'proposed', 'open'].includes(item.status))
  const source = active.filter(item => item.kind !== 'question' && item.status !== 'open').map(item => item.text)
  if (source.length > 32 && !rest && mode !== 'questions') return null
  const d = drawing(board)
  switch (mode) {
    case 'concept': concept(d, rest, source); break
    case 'compare': compare(d, rest, source); break
    case 'questions': questions(d, rest, active, selection ? [] : board.insight?.questions ?? []); break
    case 'canvas': canvas(d, rest, lean, source); break
    case 'architecture':
    case 'er': graph(d, mode === 'er', rest, source); break
    default: sequence(d, mode, rest, source)
  }
  return d.finish()
}
