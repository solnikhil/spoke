import { readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

type Provider = "fireworks" | "deepgram" | "gemini";

type CachedKey = {
  file: string;
  mtimeMs: number;
  size: number;
  key: string;
};

const ENV_NAMES: Record<Provider, string> = {
  fireworks: "FIREWORKS_API_KEY",
  deepgram: "DEEPGRAM_API_KEY",
  gemini: "GEMINI_API_KEY",
};

const cache = new Map<Provider, CachedKey>();

function cleanKey(value: string | undefined): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

export async function providerKey(provider: Provider): Promise<string | undefined> {
  if (provider !== "fireworks" && provider !== "deepgram" && provider !== "gemini") return undefined;
  if (typeof window !== "undefined" || typeof process === "undefined" || !process.versions?.node) {
    return undefined;
  }
  const fromEnv = cleanKey(process.env[ENV_NAMES[provider]]);
  if (fromEnv) return fromEnv;
  if (process.platform !== "win32") return undefined;
  let raw: Buffer | undefined;
  let encrypted: Uint8Array | undefined;
  let plain: Uint8Array | undefined;
  try {
    const local = process.env.LOCALAPPDATA?.trim() || path.join(os.homedir(), "AppData", "Local");
    const file = path.join(local, "VoiceThinkingCanvas", `${provider}.dpapi`);
    const info = await stat(file);
    if (!info.isFile()) {
      cache.delete(provider);
      return undefined;
    }
    const cached = cache.get(provider);
    if (cached && cached.file === file && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
      return cached.key;
    }
    raw = await readFile(file);
    if (raw.length === 0) {
      cache.delete(provider);
      return undefined;
    }
    encrypted = new Uint8Array(raw);
    const { Dpapi } = await import("@primno/dpapi");
    plain = Dpapi.unprotectData(encrypted, null, "CurrentUser");
    if (!(plain instanceof Uint8Array) || plain.length === 0) {
      cache.delete(provider);
      return undefined;
    }
    const key = cleanKey(new TextDecoder("utf-8").decode(plain));
    if (key) cache.set(provider, { file, mtimeMs: info.mtimeMs, size: info.size, key });
    else cache.delete(provider);
    return key;
  } catch {
    cache.delete(provider);
    return undefined;
  } finally {
    if (raw) raw.fill(0);
    if (encrypted) encrypted.fill(0);
    if (plain) plain.fill(0);
  }
}
