import type { Item } from './model.ts';

const decoded = new Map<string, ImageBitmap>();
const pending = new Map<string, Promise<void>>();
const failed = new Map<string, unknown>();

async function store(id: string, value?: Blob): Promise<Blob> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('spoke.images', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('media');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise<Blob>((resolve, reject) => {
      const transaction = db.transaction('media', value ? 'readwrite' : 'readonly');
      const media = transaction.objectStore('media');
      const op = value ? media.put(value, id) : media.get(id);
      transaction.oncomplete = () => resolve(value ?? op.result);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

export function readImage(id: string) {
  return store(id);
}

export function loadImage(id: string) {
  if (decoded.has(id)) return Promise.resolve();
  if (failed.has(id)) return Promise.reject(failed.get(id));
  const cached = pending.get(id);
  if (cached) return cached;
  const load = store(id).then(blob => createImageBitmap(blob)).then(bitmap => {
    decoded.set(id, bitmap);
    pending.delete(id);
    window.dispatchEvent(new Event('spoke:image'));
  }, error => {
    pending.delete(id);
    failed.set(id, error);
    throw error;
  });
  pending.set(id, load);
  return load;
}

export function paintImage(c: CanvasRenderingContext2D, item: Item) {
  const bitmap = item.imageId && decoded.get(item.imageId);
  if (bitmap) c.drawImage(bitmap, item.x, item.y, item.w, item.h);
  else {
    c.fillStyle = '#eeeef0';
    c.fillRect(item.x, item.y, item.w, item.h);
    c.fillStyle = '#525257';
    c.fillText('Image unavailable', item.x + 8, item.y + 22);
    if (item.imageId) void loadImage(item.imageId).catch(() => undefined);
  }
}

export async function importImage(file: File, x: number, y: number): Promise<Item> {
  if (!/^image\/(png|jpeg|webp|gif|avif)$/.test(file.type) || file.size > 24 * 1024 * 1024) throw new Error('Unsupported image');
  const source = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 2048 / Math.max(source.width, source.height));
  canvas.width = Math.max(1, Math.round(source.width * scale));
  canvas.height = Math.max(1, Math.round(source.height * scale));
  canvas.getContext('2d')!.drawImage(source, 0, 0, canvas.width, canvas.height);
  source.close();
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(), 'image/webp', .92));
  const imageId = crypto.randomUUID();
  await store(imageId, blob);
  failed.delete(imageId);
  await loadImage(imageId);
  const fit = Math.min(1, 460 / Math.max(canvas.width, canvas.height));
  const w = canvas.width * fit, h = canvas.height * fit;
  return { id: crypto.randomUUID(), imageId, x: x - w / 2, y: y - h / 2, w, h, text: 'Image', kind: 'image', status: 'accepted', color: '#ffffff' };
}
