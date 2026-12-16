import { join, resolve, dirname } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ApprovalStore } from "./approvals.js";
import { AuditLog } from "./audit.js";
import { ClaimStore } from "./claims.js";
import { systemClock, type Caller, type Claim, type Clock } from "./domain.js";
import { loadPolicy, PolicyEngine } from "./policy.js";
import type { ServerDeps } from "./server.js";

/** Project root, whether running from src/ (tsx) or dist/ (node). */
export const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export interface Settings {
  dataDir: string;
  policyPath: string;
  actor: string;
  role: string;
}

export function settingsFromEnv(env: NodeJS.ProcessEnv = process.env): Settings {
  return {
    dataDir: resolve(env.PGMCP_DATA_DIR ?? join(PROJECT_ROOT, ".data")),
    policyPath: resolve(env.PGMCP_POLICY ?? join(PROJECT_ROOT, "config", "policy.json")),
    actor: env.PGMCP_ACTOR ?? "agent",
    role: env.PGMCP_ROLE ?? "viewer",
  };
}

export const paths = (dataDir: string) => ({
  claims: join(dataDir, "claims.json"),
  approvals: join(dataDir, "approvals.json"),
  audit: join(dataDir, "audit.jsonl"),
});

export function buildDeps(s: Settings, clock: Clock = systemClock): ServerDeps {
  const policy = new PolicyEngine(loadPolicy(s.policyPath));
  const p = paths(s.dataDir);
  const caller: Caller = { actor: s.actor, role: s.role };
  return {
    policy,
    caller,
    clock,
    claims: new ClaimStore(p.claims),
    approvals: new ApprovalStore(p.approvals, clock, policy.approvalTtlMs),
    audit: new AuditLog(p.audit, clock),
  };
}

export function loadFixtureClaims(): Claim[] {
  return JSON.parse(readFileSync(join(PROJECT_ROOT, "fixtures", "claims.json"), "utf8")) as Claim[];
}

/** Seeds demo data on first run so `npm start` works out of the box. Never overwrites existing data. */
export function ensureSeeded(dataDir: string): boolean {
  const p = paths(dataDir);
  if (existsSync(p.claims)) return false;
  new ClaimStore(p.claims).replaceAll(loadFixtureClaims());
  return true;
}
