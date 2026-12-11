// Helpers to read the sample files under vectors/ and to check them.
import { createHash, createHmac } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

export const VECTORS = join(import.meta.dirname, '..', '..', 'vectors');

export const sha256 = (b: Uint8Array | string): string => createHash('sha256').update(b).digest('hex');
export const bytes = (rel: string): Buffer => readFileSync(join(VECTORS, rel));
export const json = (rel: string): any => JSON.parse(bytes(rel).toString('utf8'));

export function list(rel: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(relative(join(VECTORS, rel), p).split(sep).join('/'));
    }
  };
  walk(join(VECTORS, rel));
  return out;
}

export function sortKeysDeep(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeysDeep);
  if (v !== null && typeof v === 'object') {
    const o: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort()) o[k] = sortKeysDeep((v as Record<string, unknown>)[k]);
    return o;
  }
  return v;
}

export const canonical = (text: string): string => JSON.stringify(sortKeysDeep(JSON.parse(text)));

export const blobId = (kBlobId: Buffer, lib: string, imageId: string): string =>
  createHmac('sha256', kBlobId).update(`rl1|blob-id|${lib}|${imageId}`).digest('hex');
