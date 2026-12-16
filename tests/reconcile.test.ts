import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { AuditLog } from "../src/audit.js";
import { PROJECT_ROOT, buildDeps, loadFixtureClaims } from "../src/config.js";
import type { Claim } from "../src/domain.js";
import { reconcile } from "../src/reconcile.js";
import { FakeClock, tempDataDir } from "./helpers.js";

/**
 * claims.json can be edited directly, and the audit hash chain only protects audit.jsonl.
 * reconcile() compares the two: every decision the server executed must still show in
 * claims.json, and every decision made after the log started must have an executed entry.
 */

const executed = (log: AuditLog, claimId: string, decision: "approve" | "reject") =>
  log.append({
    actor: "agent",
    role: "finance_agent",
    action: "decide_claim",
    outcome: "executed",
    args: { claimId, decision, reason: "test reason", approvalId: "apr_00000000" },
    detail: "approved by alice",
  });

function setup() {
  const clock = new FakeClock(); // starts 2026-12-10T09:00Z, after every decision in the fixtures
  const log = new AuditLog(join(tempDataDir(), "audit.jsonl"), clock.now);
  const claims: Claim[] = loadFixtureClaims();
  const claim = (id: string) => claims.find((c) => c.id === id)!;
  return { clock, log, claims, claim };
}

describe("reconcile", () => {
  it("finds nothing when claims match the audit log", () => {
    const { log, claims, claim } = setup();
    executed(log, "CLM-1005", "approve");
    Object.assign(claim("CLM-1005"), { status: "approved", decidedBy: "agent (approved by alice)", decidedAt: "2026-12-10T09:00:00.000Z" });
    expect(reconcile(claims, log.readAll())).toEqual([]);
  });

  it("flags a claim reset to submitted after the server approved it", () => {
    const { log, claims } = setup();
    executed(log, "CLM-1005", "approve"); // claims.json still says submitted: the reset we did by hand
    expect(reconcile(claims, log.readAll())).toEqual([
      { claimId: "CLM-1005", problem: "status_changed", expected: "approved", actual: "submitted", auditSeq: 1 },
    ]);
  });

  it("flags a claim whose decision was flipped from rejected to approved", () => {
    const { log, claims, claim } = setup();
    executed(log, "CLM-1007", "reject");
    claim("CLM-1007").status = "approved";
    expect(reconcile(claims, log.readAll())).toEqual([
      { claimId: "CLM-1007", problem: "status_changed", expected: "rejected", actual: "approved", auditSeq: 1 },
    ]);
  });

  it("flags a claim approved directly in the file, with no executed entry", () => {
    const { log, claims, claim } = setup();
    log.append({ actor: "agent", role: "analyst", action: "list_claims", outcome: "allowed" }); // the log has started
    Object.assign(claim("CLM-1009"), { status: "approved", decidedBy: "someone", decidedAt: "2026-12-10T10:00:00.000Z" });
    expect(reconcile(claims, log.readAll())).toEqual([{ claimId: "CLM-1009", problem: "decided_outside_server", actual: "approved" }]);
  });

  it("does not flag decisions made before the audit log started", () => {
    const { log, claims } = setup();
    log.append({ actor: "agent", role: "analyst", action: "list_claims", outcome: "allowed" });
    // CLM-1001..1003 were decided in November 2026 by finance, before this system existed.
    expect(reconcile(claims, log.readAll())).toEqual([]);
  });

  it("flags an executed decision for a claim that no longer exists", () => {
    const { log, claims } = setup();
    executed(log, "CLM-1005", "approve");
    const without = claims.filter((c) => c.id !== "CLM-1005");
    expect(reconcile(without, log.readAll())).toEqual([
      { claimId: "CLM-1005", problem: "missing_claim", expected: "approved", auditSeq: 1 },
    ]);
  });

  it("ignores decide_claim entries that were not executed", () => {
    const { log, claims } = setup();
    for (const outcome of ["pending_approval", "error", "denied", "invalid_input"] as const) {
      log.append({ actor: "agent", role: "finance_agent", action: "decide_claim", outcome, args: { claimId: "CLM-1005", decision: "approve" } });
    }
    expect(reconcile(claims, log.readAll())).toEqual([]);
  });
});

/** Runs the real CLI in a child process, the way a human would. */
function cli(dataDir: string, ...args: string[]): { code: number; out: string } {
  try {
    const out = execFileSync(process.execPath, ["--import", "tsx", join(PROJECT_ROOT, "src", "cli.ts"), ...args], {
      env: { ...process.env, PGMCP_DATA_DIR: dataDir },
      encoding: "utf8",
    });
    return { code: 0, out };
  } catch (e) {
    const err = e as { status: number; stdout: string };
    return { code: err.status, out: err.stdout };
  }
}

describe("approvals audit reconcile (CLI)", () => {
  it("exits 1 and names the claim on a mismatch, exits 0 once they match", () => {
    const dir = tempDataDir();
    cli(dir, "seed");
    const deps = buildDeps({ dataDir: dir, policyPath: join(PROJECT_ROOT, "config", "policy.json"), actor: "agent", role: "finance_agent" });
    executed(deps.audit, "CLM-1005", "approve");

    const bad = cli(dir, "audit", "reconcile");
    expect(bad.code).toBe(1);
    expect(bad.out).toMatch(/CLM-1005/);
    expect(bad.out).toMatch(/status_changed/);

    deps.claims.update("CLM-1005", (c) => {
      c.status = "approved";
      c.decidedAt = new Date().toISOString();
    });
    const good = cli(dir, "audit", "reconcile");
    expect(good.code).toBe(0);
    expect(good.out).toMatch(/^OK/);
  }, 30_000);
});
