import assert from 'node:assert/strict';
import { boardRoutes, labelPlacer, routeLabel } from './routing.ts';
import { tidyBoard } from './tidyBoard.ts';
import { applyStudioPlan } from './studio.ts';

const extended = ['orbit', 'forkJoin', 'mixedPorts', 'roundTrip', 'vertical', 'weave', 'resize', 'drag'];

function evolvingBoard(kind, seed) {
  const board = { items: [], edges: [] };
  const { items, edges } = board;
  const add = (text, x, y, w = 178, h = 88) => {
    items.push({ id: text, text, x: x - w / 2, y: y - h / 2, w, h, kind: 'feature', status: 'accepted', color: '#dbeafe' });
  };
  const connect = (a, b, label, ports = {}) => {
    edges.push({ id: `${a}:${b}`, from: items[a].id, to: items[b].id, label, ...ports });
  };
  const span = 360 + seed % 121;
  const count = 3 + seed % 5;
  if (kind === 'orbit') {
    const steps = ['Plan', 'Design', 'Build', 'Review', 'Test', 'Release', 'Monitor', 'Learn'];
    steps.forEach((text, i) => {
      const angle = i * Math.PI / 4 + seed * .037;
      add(text, span * Math.cos(angle), span * Math.sin(angle));
    });
    add('Release owner', 0, 0, 214, 126);
    steps.forEach((_, i) => {
      connect(i, (i + 1) % steps.length, 'next');
      if (i % 2 === 0) connect(8, i, 'checks');
    });
  } else if (kind === 'forkJoin' || kind === 'vertical' || kind === 'mixedPorts') {
    const vertical = kind === 'vertical';
    add('Start', 0, 0, 230, 150);
    add('Finish', vertical ? 0 : 2 * span, vertical ? 2 * span : 0, 230, 150);
    for (let i = 0; i < count; i++) {
      const offset = (i - (count - 1) / 2) * (vertical ? 340 : 210);
      add(`Check ${i + 1}`, vertical ? offset : span, vertical ? span : offset,
        130 + (seed * 11 + i * 47) % 145, 70 + (seed * 3 + i * 23) % 83);
      const pin = kind === 'mixedPorts' && i === Math.floor(count / 2);
      connect(0, i + 2, 'validates', pin ? { startPort: 'right' } : {});
      connect(i + 2, 1, 'reports', pin ? { endPort: 'left' } : {});
    }
  } else if (kind === 'roundTrip') {
    for (let i = 0; i < count; i++) {
      add(`Peer ${i}`, i * span, (i % 2) * (seed % 75));
      if (!i) continue;
      connect(i - 1, i, 'request', { startPort: 'right', endPort: 'left' });
      connect(i, i - 1, 'reply');
    }
  } else if (kind === 'weave') {
    add('Source', 0, 0);
    add('Target', span * 5, 0);
    for (let i = 1; i < 5; i++) add(`Block ${i}`, span * i, (i % 2 ? 1 : -1) * 105, 250, 340 + seed % 130);
    connect(0, 1, 'through', { startPort: 'right', endPort: 'left' });
  } else {
    add('Browser', -span, 0);
    add('API', span, 0);
    add('Inspector', 0, kind === 'drag' ? -240 + (seed % 25) * 20 : 155, 260, kind === 'resize' ? 60 + (seed % 25) * 10 : 120);
    connect(0, 1, 'fetches');
    add('Notes', -span, 510);
    add('Decisions', span, 510);
    connect(3, 4, 'confirms');
    const original = boardRoutes(board);
    const moved = structuredClone(board);
    moved.items[2].y -= 50;
    if (kind === 'resize') moved.items[2].h += 100;
    assert.deepEqual(boardRoutes(moved).get('3:4'), original.get('3:4'));
    moved.items[2] = { ...items[2] };
    assert.deepEqual(boardRoutes(moved), original);
  }
  return board;
}

function growingBoard(seed) {
  let board = { items: [{ id: 'home', x: 0, y: 0, w: 260, h: 180, text: 'Dashboard',
    color: '#fff', kind: 'feature', status: 'accepted' }], edges: [] };
  const fields = ['Balance', 'Bills', 'Spending', 'Renewals', 'Insights', 'Investments', 'Savings', 'Taxes'];
  const batch = 1 + seed % 4;
  for (let turn = 0; turn < fields.length; turn += batch) {
    const patches = [], layout = [];
    for (const text of fields.slice(turn, turn + batch)) {
      patches.push({ op: 'add', ref: text, text }, { op: 'connect', from: 'home', to: text, label: 'depends on' });
      layout.push({ id: text, x: 310 + seed % 11, y: layout.length * (115 + seed % 35), w: 200, h: 96 });
    }
    const plan = { patches, layout, confidence: 1, insight: { summary: '', decisions: [], questions: [], considerations: [] } };
    const preview = applyStudioPlan(board, plan, { preview: true }).board;
    const next = applyStudioPlan(board, plan).board;
    const positions = b => b.items.map(n => [n.x, n.y, n.w, n.h]);
    assert.deepEqual(positions(next), positions(preview));
    assert.deepEqual(positions(next).slice(0, board.items.length), positions(board));
    assert.equal(next.items.length, board.items.length + layout.length);
    for (const [i, a] of next.items.entries()) {
      for (const b of next.items.slice(i + 1)) {
        assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y);
      }
    }
    board = next;
  }
  return board;
}

function fixture(kind, seed) {
  if (extended.includes(kind)) return evolvingBoard(kind, seed);
  if (kind === 'streaming') return growingBoard(seed);
  let state = seed;
  const random = n => Math.floor(((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32) * n);
  const items = [], edges = [];
  function node(x, y, w = 200, h = 96) {
    const id = String(items.length);
    items.push({ id, x, y, w, h, text: `Service ${id}`, kind: 'feature', status: 'accepted', color: '#ffedd5' });
  }
  function link(a, b, ports = {}) {
    if (a === b || edges.some(e => e.from === String(a) && e.to === String(b))) return;
    edges.push({ id: `e${edges.length}`, from: String(a), to: String(b), label: ['shows', 'writes to', 'depends on'][random(3)], ...ports });
  }
  if (kind === 'dashboard' || kind === 'merge') {
    const count = 3 + seed % 8;
    node(0, seed % 2 ? 0 : (count - 1) * 78, 260, 180);
    const gap = [56, 80, 110, 144, 180][seed % 5];
    for (let i = 1; i <= count; i++) {
      node(260 + gap, (i - 1) * 156);
      if (kind === 'dashboard') link(0, i);
      else link(i, 0);
    }
  } else if (kind === 'cleanup') {
    for (let i = 0; i < 15; i++) node(i * 300, 0);
    for (let i = 1; i <= 7; i++) {
      link(0, i);
      link(i, 8 + ((i + seed) % 7));
    }
    return tidyBoard({ items, edges });
  } else {
    const columns = kind === 'large' ? 10 : 5;
    const rows = kind === 'large' ? 8 : 4;
    for (let i = 0; i < columns * rows; i++) {
      node(i % columns * 308 + random(28), Math.floor(i / columns) * 180 + random(22), 164 + random(70), 82 + random(34));
      if (i % columns) link(i - 1, i);
      if (i >= columns && !random(3)) link(i - columns, i);
    }
    for (let i = 0; i < columns * 2; i++) {
      const a = random(items.length), b = random(items.length);
      if (kind === 'feedback') link(Math.max(a, b), Math.min(a, b));
      else link(a, b, kind === 'pinned' ? { startPort: 'right', endPort: 'left' } : {});
    }
  }
  return { items, edges };
}

function segments(route) {
  const points = route.pts ?? Array.from({ length: 25 }, (_, i) => routeLabel(route, i / 24));
  return points.slice(1).map((p, i) => [points[i], p]);
}

function enters([a, b], n) {
  let low = 0, high = 1;
  for (const axis of ['x', 'y']) {
    const d = b[axis] - a[axis], min = n[axis] + 0.01, max = n[axis] + (axis === 'x' ? n.w : n.h) - 0.01;
    if (!d) {
      if (a[axis] < min || a[axis] > max) return false;
    } else {
      const u = (min - a[axis]) / d, v = (max - a[axis]) / d;
      low = Math.max(low, Math.min(u, v));
      high = Math.min(high, Math.max(u, v));
    }
  }
  return high > low;
}

function crosses([a, b], [c, d]) {
  const side = (u, v, p) => (v.x - u.x) * (p.y - u.y) - (v.y - u.y) * (p.x - u.x);
  return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
}

function run(kind, count) {
  const times = [];
  let collisions = 0, crossings = 0, hidden = 0, links = 0, sharedAnchors = 0;
  for (let seed = 1; seed <= count; seed++) {
    const board = fixture(kind, seed);
    const start = performance.now();
    const routes = boardRoutes(board);
    assert.equal(routes.size, board.edges.length);
    const place = labelPlacer(board.items, [...routes.values()]);
    for (const edge of board.edges) {
      const label = place(routes.get(edge.id), 12 + edge.label.length * 7, 21);
      if (!label) hidden++;
    }
    times.push(performance.now() - start);
    links += routes.size;
    const anchors = new Set();
    for (const edge of board.edges) {
      const r = routes.get(edge.id);
      for (const [id, x, y] of [[edge.from, r.sx, r.sy], [edge.to, r.ex, r.ey]]) {
        const n = board.items.find(item => item.id === id);
        const key = `${id}:${Math.max(n.x, Math.min(x, n.x + n.w)).toFixed(2)}:${Math.max(n.y, Math.min(y, n.y + n.h)).toFixed(2)}`;
        if (anchors.has(key)) sharedAnchors++;
        anchors.add(key);
      }
    }
    const paths = [...routes.values()].map(segments);
    paths.forEach((path, i) => {
      if (board.items.some(n => path.some(s => enters(s, n)))) collisions++;
      for (let j = 0; j < i; j++) {
        if (path.some(s => paths[j].some(t => crosses(s, t)))) crossings++;
      }
    });
  }
  times.sort((a, b) => a - b);
  return { kind, count, links, collisions, crossings, hidden, sharedAnchors, medianMs: +times[Math.floor(count / 2)].toFixed(2),
    p95Ms: +times[Math.ceil(count * .95) - 1].toFixed(2) };
}

const count = Number(process.argv[2] ?? 30);
assert.ok(Number.isInteger(count) && count > 0);
const standard = ['dashboard', 'merge', 'cleanup', 'architecture', 'feedback', 'pinned', 'large', 'streaming'];
for (const kind of process.argv.includes('--extended') ? extended : standard) {
  console.log(JSON.stringify(run(kind, kind === 'large' ? Math.ceil(count / 5) : count)));
}
