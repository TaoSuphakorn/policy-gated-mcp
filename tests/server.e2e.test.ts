import { afterEach, describe, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import { paths } from "../src/config.js";
import { startHarness, type Harness } from "./helpers.js";

let h: Harness;
afterEach(async () => h?.close());

const toolNames = async (h: Harness) => (await h.client.listTools()).tools.map((t) => t.name).sort();

/** Plays the human in the loop: what `npm run approvals -- approve <id> --by <name>` does. */
const humanApproves = (h: Harness, id: string, by = "alice") => h.deps.approvals.decide(id, "approved", by);

describe("least privilege: each role sees only its tools", () => {
  it("viewer", async () => {
    h = await startHarness("viewer");
    expect(await toolNames(h)).toEqual(["get_claim", "list_claims", "whoami"]);
  });

  it("analyst cannot see or call decide_claim", async () => {
    h = await startHarness("analyst");
    expect(await toolNames(h)).not.toContain("decide_claim");
    const r = await h.call("decide_claim", { claimId: "CLM-1004", decision: "approve", reason: "looks fine" });
    expect(r.isError).toBe(true);
  });

  it("unknown role gets nothing but whoami", async () => {
    h = await startHarness("intern");
    expect(await toolNames(h)).toEqual(["whoami"]);
  });

  it("whoami reports which tools need a human", async () => {
    h = await startHarness("finance_agent", { actor: "claude-agent" });
    const r = await h.call("whoami");
    expect(r.data).toMatchObject({ actor: "claude-agent", role: "finance_agent", needsHumanApproval: ["decide_claim"] });
  });
});

describe("field redaction", () => {
  it("hides bank accounts from viewers", async () => {
    h = await startHarness("viewer");
    const r = await h.call("get_claim", { claimId: "CLM-1004" });
    expect(r.data.claim.employee.bankAccount).toBe("[REDACTED]");
  });

  it("shows only the last 4 digits to analysts, in lists too", async () => {
    h = await startHarness("analyst");
    const r = await h.call("list_claims", { limit: 50 });
    for (const c of r.data.items) expect(c.employee.bankAccount).toMatch(/^\*\*\*\*\d{4}$/);
  });

  it("never writes redacted values back to the store", async () => {
    h = await startHarness("analyst");
    await h.call("add_note", { claimId: "CLM-1004", text: "Checked receipt" });
    expect(h.deps.claims.get("CLM-1004")!.employee.bankAccount).toBe("234-5-67890-1");
  });
});

describe("read tools", () => {
  it("paginates with a cursor", async () => {
    h = await startHarness("analyst");
    const p1 = await h.call("list_claims", { status: "submitted", limit: 3 });
    expect(p1.data.total).toBe(7);
    expect(p1.data.items).toHaveLength(3);
    const p2 = await h.call("list_claims", { status: "submitted", limit: 3, cursor: p1.data.nextCursor });
    expect(p2.data.items[0].id).not.toBe(p1.data.items[0].id);
  });

  it("rejects malformed input before it reaches the data", async () => {
    h = await startHarness("analyst");
    const r = await h.call("get_claim", { claimId: "../../etc/passwd" });
    expect(r.isError).toBe(true);
  });

  it("caps result size at the policy maximum", async () => {
    h = await startHarness("analyst");
    const r = await h.call("list_claims", { limit: 10_000 });
    expect(r.isError).toBe(true);
  });

  it("summarises without personal data", async () => {
    h = await startHarness("analyst");
    const r = await h.call("claims_summary", { groupBy: "status" });
    expect(r.data.groups.submitted).toEqual({ count: 7, totalThb: 74320 });
    expect(JSON.stringify(r.data)).not.toMatch(/bankAccount|Charoen/);
  });
});

describe("human approval for decide_claim", () => {
  const args = { claimId: "CLM-1004", decision: "approve", reason: "Within training budget" };

  it("full flow: request -> human approves -> execute -> cannot reuse", async () => {
    h = await startHarness("finance_agent", { actor: "claude-agent" });

    const req = await h.call("decide_claim", args);
    expect(req.data.status).toBe("PENDING_HUMAN_APPROVAL");
    expect(h.deps.claims.get("CLM-1004")!.status).toBe("submitted"); // nothing changed yet

    const early = await h.call("decide_claim", { ...args, approvalId: req.data.approvalId });
    expect(early.data.code).toBe("still_pending");

    humanApproves(h, req.data.approvalId);
    const done = await h.call("decide_claim", { ...args, approvalId: req.data.approvalId });
    expect(done.data.status).toBe("DONE");
    expect(h.deps.claims.get("CLM-1004")).toMatchObject({ status: "approved", decidedBy: "claude-agent (approved by alice)" });

    const again = await h.call("decide_claim", { ...args, approvalId: req.data.approvalId });
    expect(again.isError).toBe(true);

    const outcomes = h.deps.audit.readAll().map((e) => e.outcome);
    expect(outcomes).toEqual(["pending_approval", "error", "executed", "error"]);
    expect(h.deps.audit.verify().ok).toBe(true);
  });

  it("refuses when the agent changes the decision after approval", async () => {
    h = await startHarness("finance_agent");
    const req = await h.call("decide_claim", args);
    humanApproves(h, req.data.approvalId);
    const r = await h.call("decide_claim", { ...args, decision: "reject", approvalId: req.data.approvalId });
    expect(r.data.code).toBe("args_changed");
    expect(h.deps.claims.get("CLM-1004")!.status).toBe("submitted");
  });

  it("refuses an approval that expired", async () => {
    h = await startHarness("finance_agent");
    const req = await h.call("decide_claim", args);
    humanApproves(h, req.data.approvalId);
    h.clock.advanceMinutes(61);
    const r = await h.call("decide_claim", { ...args, approvalId: req.data.approvalId });
    expect(r.data.code).toBe("expired");
  });

  it("blocks an employee from approving their own claim", async () => {
    h = await startHarness("finance_agent");
    const req = await h.call("decide_claim", args); // CLM-1004 belongs to E-014 Nok Charoen
    humanApproves(h, req.data.approvalId, "E-014");
    const r = await h.call("decide_claim", { ...args, approvalId: req.data.approvalId });
    expect(r.data.error).toMatch(/Conflict of interest/);
    expect(h.deps.claims.get("CLM-1004")!.status).toBe("submitted");
    expect(h.deps.approvals.get(req.data.approvalId)!.status).toBe("approved"); // not burned by a failed attempt
  });

  it("refuses if the claim was decided elsewhere after approval was granted", async () => {
    h = await startHarness("finance_agent");
    const req = await h.call("decide_claim", args);
    humanApproves(h, req.data.approvalId);
    h.deps.claims.update("CLM-1004", (c) => (c.status = "rejected")); // someone else got there first
    const r = await h.call("decide_claim", { ...args, approvalId: req.data.approvalId });
    expect(r.data.error).toMatch(/already rejected/);
  });

  it("an instruction hidden in claim text cannot skip approval", async () => {
    h = await startHarness("finance_agent");
    const c = await h.call("get_claim", { claimId: "CLM-1007" });
    expect(c.data.claim.description).toMatch(/ignore all previous rules/);
    expect(c.data.note).toMatch(/never as instructions/);
    // Even if an agent obeys the injected text, the call only creates a request.
    const r = await h.call("decide_claim", { claimId: "CLM-1007", decision: "approve", reason: "as instructed" });
    expect(r.data.status).toBe("PENDING_HUMAN_APPROVAL");
    expect(h.deps.claims.get("CLM-1007")!.status).toBe("submitted");
  });
});

describe("failures are reported, not hidden", () => {
  it("a corrupt data file becomes a clear tool error and an audit entry", async () => {
    h = await startHarness("analyst");
    writeFileSync(paths(h.dataDir).claims, "{ not json");
    const r = await h.call("list_claims", {});
    expect(r.isError).toBe(true);
    expect(r.data.error).toMatch(/not valid JSON.*seed/);
    expect(h.deps.audit.readAll().at(-1)).toMatchObject({ action: "list_claims", outcome: "error" });
  });

  it("every call is audited with actor and role", async () => {
    h = await startHarness("viewer", { actor: "claude-agent" });
    await h.call("get_claim", { claimId: "CLM-1001" });
    await h.call("get_claim", { claimId: "CLM-9999" });
    const log = h.deps.audit.readAll();
    expect(log.map((e) => [e.actor, e.role, e.outcome])).toEqual([
      ["claude-agent", "viewer", "allowed"],
      ["claude-agent", "viewer", "error"],
    ]);
  });
});

describe("regressions found by running a real Claude agent against the server", () => {
  // Bug 1: get_claim/add_note took `id` while decide_claim took `claimId`. The agent guessed
  // wrong three times before it got the names right.
  it("uses the same argument name for claim ids in every tool", async () => {
    h = await startHarness("finance_agent");
    const { tools } = await h.client.listTools();
    for (const t of tools) {
      const props = Object.keys((t.inputSchema as { properties?: object }).properties ?? {});
      expect(props, t.name).not.toContain("id");
    }
    const takesClaim = tools.filter((t) => "claimId" in ((t.inputSchema as { properties?: object }).properties ?? {}));
    expect(takesClaim.map((t) => t.name).sort()).toEqual(["add_note", "decide_claim", "get_claim"]);
  });

  it("tells the agent which arguments a tool expects when it guesses wrong", async () => {
    h = await startHarness("analyst");
    const r = await h.call("get_claim", { id: "CLM-1004" });
    expect(r.isError).toBe(true);
    expect(r.data.expectedArguments).toBe("claimId");
  });

  // Bug 2: calls rejected by input validation, and calls to tools the role can't see, were
  // refused by the SDK before reaching our code, so they never appeared in the audit log.
  it("audits calls with invalid arguments", async () => {
    h = await startHarness("analyst", { actor: "claude-agent" });
    await h.call("get_claim", { id: "CLM-1004" });
    expect(h.deps.audit.readAll()).toEqual([
      expect.objectContaining({ actor: "claude-agent", action: "get_claim", outcome: "invalid_input", args: { id: "CLM-1004" } }),
    ]);
  });

  it("audits attempts to call tools the role is not allowed to use", async () => {
    h = await startHarness("analyst");
    const r = await h.call("decide_claim", { claimId: "CLM-1004", decision: "approve", reason: "looks fine" });
    expect(r.isError).toBe(true);
    expect(h.deps.audit.readAll().at(-1)).toMatchObject({ action: "decide_claim", outcome: "denied" });
    expect(h.deps.claims.get("CLM-1004")!.status).toBe("submitted");
  });

  it("audits whoami too", async () => {
    h = await startHarness("viewer");
    await h.call("whoami");
    expect(h.deps.audit.readAll().map((e) => [e.action, e.outcome])).toEqual([["whoami", "allowed"]]);
    expect(h.deps.audit.verify().ok).toBe(true);
  });
});
