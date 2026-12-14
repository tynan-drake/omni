import { promises as fs } from "fs";
import path from "path";

const CACHE_DIR = path.join(process.cwd(), "data", "cache");
const MAX_MEMORY_ENTRIES = 500;
const memoryCache = new Map<string, unknown>();
let dirReady: Promise<void> | null = null;

const keyToFile = (key: string) =>
  path.join(CACHE_DIR, `${key.toLowerCase().replace(/[^a-z0-9_-]+/gi, "-")}.json`);

function remember(key: string, value: unknown): void {
  if (memoryCache.has(key)) memoryCache.delete(key);
  else if (memoryCache.size >= MAX_MEMORY_ENTRIES) {
    const oldest = memoryCache.keys().next().value;
    if (oldest !== undefined) memoryCache.delete(oldest);
  }
  memoryCache.set(key, value);
}

export async function cacheGet<T>(key: string): Promise<T | null> {
  if (memoryCache.has(key)) {
    const value = memoryCache.get(key) as T;
    remember(key, value);
    return value;
  }
  try {
    const raw = await fs.readFile(keyToFile(key), "utf8");
    const parsed = JSON.parse(raw) as T;
    remember(key, parsed);
    return parsed;
  } catch {
    return null;
  }
}

export async function cacheSet(key: string, value: unknown): Promise<void> {
  remember(key, value);
  try {
    dirReady ??= fs.mkdir(CACHE_DIR, { recursive: true }).then(() => undefined);
    await dirReady;
    await fs.writeFile(keyToFile(key), JSON.stringify(value), "utf8");
  } catch {
    // Cache write failures are non-fatal (e.g. read-only serverless FS).
  }
}
