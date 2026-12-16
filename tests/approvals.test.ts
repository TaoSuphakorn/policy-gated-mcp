import { beforeEach, describe, expect, it } from "vitest";
import { join } from "node:path";
import { ApprovalStore } from "../src/approvals.js";
import { FakeClock, tempDataDir } from "./helpers.js";

const args = { claimId: "CLM-1004", decision: "approve", reason: "Within training budget" };
let clock: FakeClock;
let store: ApprovalStore;

beforeEach(() => {
  clock = new FakeClock();
  store = new ApprovalStore(join(tempDataDir(), "approvals.json"), clock.now, 60 * 60_000);
});

const codeOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as { code?: string }).code;
  }
  return "no error";
};

describe("ApprovalStore", () => {
  it("runs the happy path: request, approve, check, consume", () => {
    const req = store.create("decide_claim", args, "agent");
    store.decide(req.id, "approved", "alice");
    expect(store.check(req.id, "decide_claim", args, "agent").decidedBy).toBe("alice");
    store.consume(req.id);
    expect(store.get(req.id)?.status).toBe("consumed");
  });

  it("refuses use before a human decides", () => {
    const req = store.create("decide_claim", args, "agent");
    expect(codeOf(() => store.check(req.id, "decide_claim", args, "agent"))).toBe("still_pending");
  });

  it("refuses self-approval (separation of duties), case-insensitively", () => {
    const req = store.create("decide_claim", args, "Agent");
    expect(codeOf(() => store.decide(req.id, "approved", " agent "))).toBe("invalid_decision");
  });

  it("refuses a rejected request", () => {
    const req = store.create("decide_claim", args, "agent");
    store.decide(req.id, "rejected", "alice", "Need receipt");
    expect(codeOf(() => store.check(req.id, "decide_claim", args, "agent"))).toBe("rejected");
  });

  it("is single use", () => {
    const req = store.create("decide_claim", args, "agent");
    store.decide(req.id, "approved", "alice");
    store.consume(req.id);
    expect(codeOf(() => store.check(req.id, "decide_claim", args, "agent"))).toBe("already_used");
  });

  it("refuses when the arguments changed after approval", () => {
    const req = store.create("decide_claim", args, "agent");
    store.decide(req.id, "approved", "alice");
    expect(codeOf(() => store.check(req.id, "decide_claim", { ...args, decision: "reject" }, "agent"))).toBe("args_changed");
  });

  it("refuses another tool or another requester", () => {
    const req = store.create("decide_claim", args, "agent");
    store.decide(req.id, "approved", "alice");
    expect(codeOf(() => store.check(req.id, "add_note", args, "agent"))).toBe("wrong_tool");
    expect(codeOf(() => store.check(req.id, "decide_claim", args, "other-agent"))).toBe("different_requester");
  });

  it("expires: cannot be decided or used after the TTL", () => {
    const a = store.create("decide_claim", args, "agent");
    const b = store.create("decide_claim", args, "agent");
    store.decide(b.id, "approved", "alice");
    clock.advanceMinutes(61);
    expect(codeOf(() => store.decide(a.id, "approved", "alice"))).toBe("expired");
    expect(codeOf(() => store.check(b.id, "decide_claim", args, "agent"))).toBe("expired");
    expect(store.list("pending")).toHaveLength(0);
  });

  it("reports unknown ids", () => {
    expect(codeOf(() => store.check("apr_deadbeef", "decide_claim", args, "agent"))).toBe("not_found");
  });
});
