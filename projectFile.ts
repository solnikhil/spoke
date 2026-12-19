import { z } from 'zod';
import { VISUAL_SHAPES } from './studio.ts';
import { importImage, readImage } from './boardImages.ts';
import type { Board } from './model.ts';

const id = z.string().min(1).max(200);
const coordinate = z.number().finite().min(-1e7).max(1e7);
const port = z.enum(['left', 'right', 'top', 'bottom']);
const size = z.number().positive().max(100000);
const visual = z.object({
  shape: z.enum(VISUAL_SHAPES), icon: z.string().optional(), lines: z.array(z.string()).max(100).optional(),
  paths: z.array(z.array(coordinate).min(4).max(2048).refine(points => points.length % 2 === 0)).max(1024).optional(),
});
const board = z.object({
  items: z.array(z.object({
    id, kind: id, status: id, text: z.string(), x: coordinate, y: coordinate, w: size, h: size, color: id,
    group: id.optional(), visual: visual.optional(), imageId: id.optional(),
    presentation: z.enum(['loose', 'outline', 'diagram']).optional(),
    emphasis: z.enum(['circle', 'underline']).optional(),
    enclosure: id.optional(),
    frames: z.array(z.object({ id, name: z.string().trim().min(1).max(60) })).max(6).optional(),
    binding: z.object({ id, port, end: z.enum(['start', 'end']) }).optional(),
    labelPosition: z.object({ x: coordinate, y: coordinate }).optional(),
  })).max(5000),
  edges: z.array(z.object({
    id, from: id, to: id, label: z.string().optional(), startPort: port.optional(), endPort: port.optional(),
  })).max(10000),
  insight: z.object({
    summary: z.string(), decisions: z.array(z.string()), questions: z.array(z.string()),
    considerations: z.array(z.string()), evidence: z.array(z.string().max(400)).max(8).optional(), answer: z.string().optional(),
  }).optional(),
}).refine(value => {
  const items = new Set(value.items.map(item => item.id));
  const ids = new Set([...items, ...value.edges.map(edge => edge.id)]);
  return ids.size === value.items.length + value.edges.length &&
    value.edges.every(edge => items.has(edge.from) && items.has(edge.to) && edge.from !== edge.to) &&
    value.items.every(item => !item.binding || items.has(item.binding.id));
});
const project = z.object({
  format: z.literal('spoke.project.v1'), title: z.string().max(60), board,
  images: z.array(z.tuple([id, z.string().regex(/^data:image\/webp;base64,[A-Za-z0-9+/]+=*$/)])),
});
const limit = 32 * 1024 * 1024;

export async function exportProject(title: string, board: Board) {
  const images = [];
  const ids = new Set(board.items.flatMap(item => item.imageId ? [item.imageId] : []));
  let total = 0;
  for (const id of ids) {
    const image = await readImage(id);
    total += image.size;
    if (total > limit) throw new Error();
    const url = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = reject;
      reader.readAsDataURL(image);
    });
    images.push([id, url]);
  }
  const value = project.parse({ format: 'spoke.project.v1', title, board, images });
  const blob = new Blob([JSON.stringify(value)], { type: 'application/json' });
  if (blob.size > limit) throw new Error();
  return blob;
}

export async function openProject(file: File) {
  if (file.size > limit) throw new Error();
  const value = project.parse(JSON.parse(await file.text()));
  const images = new Map(value.images);
  const imported = new Map<string, string>();
  for (const item of value.board.items) {
    if (!item.imageId) continue;
    const key = item.imageId;
    if (!imported.has(key)) {
      const data = images.get(key);
      if (!data) throw new Error();
      const bytes = Uint8Array.from(atob(data.split(',')[1]), char => char.charCodeAt(0));
      const image = await importImage(new File([bytes], 'asset.webp', { type: 'image/webp' }), 0, 0);
      imported.set(key, image.imageId!);
    }
    item.imageId = imported.get(key);
  }
  return { title: value.title, board: value.board };
}
