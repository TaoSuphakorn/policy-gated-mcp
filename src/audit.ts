import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { createHash } from "node:crypto";
import type { Clock } from "./domain.js";

export type AuditOutcome =
  | "allowed"
  | "denied"
  | "invalid_input"
  | "pending_approval"
  | "approval_decided"
  | "executed"
  | "error";

export interface AuditInput {
  actor: string;
  role: string;
  action: string;
  outcome: AuditOutcome;
  args?: unknown;
  detail?: string;
}

export interface AuditEntry extends AuditInput {
  seq: number;
  ts: string;
  prevHash: string;
  hash: string;
}

const GENESIS = "0".repeat(64);

/** Stable JSON: object keys sorted, so the same entry always hashes the same way. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

function hashEntry(entry: Omit<AuditEntry, "hash">): string {
  return createHash("sha256").update(canonicalJson(entry)).digest("hex");
}

/**
 * Append-only JSONL log. Each entry stores the hash of the previous one, so editing or
 * deleting a line in the middle breaks the chain and `verify()` reports where.
 *
 * Limitation: someone who can rewrite the whole file can rebuild a valid chain. In
 * production you would ship the latest hash to a separate system (see docs/SECURITY.md).
 */
export class AuditLog {
  constructor(private readonly path: string, private readonly clock: Clock) {}

  private lastEntry(): AuditEntry | undefined {
    if (!existsSync(this.path)) return undefined;
    const lines = readFileSync(this.path, "utf8").trimEnd().split("\n").filter(Boolean);
    const last = lines.at(-1);
    return last ? (JSON.parse(last) as AuditEntry) : undefined;
  }

  append(input: AuditInput): AuditEntry {
    mkdirSync(dirname(this.path), { recursive: true });
    const prev = this.lastEntry();
    const base: Omit<AuditEntry, "hash"> = {
      ...input,
      seq: (prev?.seq ?? 0) + 1,
      ts: this.clock().toISOString(),
      prevHash: prev?.hash ?? GENESIS,
    };
    const entry: AuditEntry = { ...base, hash: hashEntry(base) };
    appendFileSync(this.path, JSON.stringify(entry) + "\n", "utf8");
    return entry;
  }

  readAll(): AuditEntry[] {
    if (!existsSync(this.path)) return [];
    return readFileSync(this.path, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as AuditEntry);
  }

  verify(): { ok: true; entries: number } | { ok: false; brokenAt: number; reason: string } {
    let prevHash = GENESIS;
    let expectedSeq = 1;
    const lines = existsSync(this.path) ? readFileSync(this.path, "utf8").split("\n").filter(Boolean) : [];
    for (const [i, line] of lines.entries()) {
      const lineNo = i + 1;
      let entry: AuditEntry;
      try {
        entry = JSON.parse(line) as AuditEntry;
      } catch {
        return { ok: false, brokenAt: lineNo, reason: "line is not valid JSON" };
      }
      const { hash, ...rest } = entry;
      if (entry.seq !== expectedSeq) return { ok: false, brokenAt: lineNo, reason: `expected seq ${expectedSeq}, found ${entry.seq}` };
      if (entry.prevHash !== prevHash) return { ok: false, brokenAt: lineNo, reason: "prevHash does not match previous entry" };
      if (hashEntry(rest) !== hash) return { ok: false, brokenAt: lineNo, reason: "entry content does not match its hash" };
      prevHash = hash;
      expectedSeq++;
    }
    return { ok: true, entries: lines.length };
  }
}
