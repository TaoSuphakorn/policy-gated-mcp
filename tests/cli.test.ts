import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { PROJECT_ROOT, buildDeps } from "../src/config.js";
import { tempDataDir } from "./helpers.js";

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

describe("approvals CLI", () => {
  it("lists, refuses a conflicted approver, approves, and logs the decision", () => {
    const dir = tempDataDir();
    cli(dir, "seed");
    const deps = buildDeps({ dataDir: dir, policyPath: join(PROJECT_ROOT, "config", "policy.json"), actor: "claude-agent", role: "finance_agent" });
    const req = deps.approvals.create("decide_claim", { claimId: "CLM-1004", decision: "approve", reason: "ok budget" }, "claude-agent");

    expect(cli(dir, "list").out).toContain(req.id);

    const self = cli(dir, "approve", req.id, "--by", "Nok Charoen");
    expect(self.code).toBe(1);
    expect(self.out).toMatch(/own claim/);

    const sameActor = cli(dir, "approve", req.id, "--by", "claude-agent");
    expect(sameActor.code).toBe(1);
    expect(sameActor.out).toMatch(/invalid_decision/);

    const ok = cli(dir, "approve", req.id, "--by", "alice", "--note", "receipt checked");
    expect(ok.code).toBe(0);
    expect(deps.approvals.get(req.id)).toMatchObject({ status: "approved", decidedBy: "alice" });

    expect(cli(dir, "audit", "verify").out).toMatch(/OK: 1 entries/);
    expect(cli(dir, "audit", "tail").out).toMatch(/alice\/human-approver approval:approve -> approval_decided \(receipt checked\)/);
  }, 30_000);

  it("prints usage and fails on unknown commands", () => {
    const r = cli(tempDataDir(), "frobnicate");
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/Unknown command/);
  }, 15_000);
});
