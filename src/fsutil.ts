import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from "node:fs";
import { dirname } from "node:path";
import { randomBytes } from "node:crypto";

/** Thrown when a data file exists but cannot be parsed. Callers surface this instead of silently starting empty. */
export class CorruptDataError extends Error {
  constructor(public readonly path: string, cause: unknown) {
    super(`Data file is not valid JSON: ${path}. Restore it from backup or re-run "npm run seed -- --force". (${String(cause)})`);
    this.name = "CorruptDataError";
  }
}

export function readJson<T>(path: string, fallback: T): T {
  if (!existsSync(path)) return fallback;
  const raw = readFileSync(path, "utf8");
  try {
    return JSON.parse(raw) as T;
  } catch (err) {
    throw new CorruptDataError(path, err);
  }
}

/** Write to a temp file then rename, so a crash mid-write never leaves a half-written file. */
export function writeJsonAtomic(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", "utf8");
  renameSync(tmp, path);
}
