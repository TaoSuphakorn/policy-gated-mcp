import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { loadPolicy, PolicyEngine, type Policy } from "../src/policy.js";
import { PROJECT_ROOT } from "../src/config.js";
import { tempDataDir } from "./helpers.js";

const policy: Policy = {
  version: 1,
  roles: {
    viewer: { tools: ["get_claim"], redact: { "employee.bankAccount": "hide" } },
    analyst: { tools: ["get_claim", "decide_claim"], redact: { "employee.bankAccount": "last4", "missing.path": "hide" } },
  },
  approvalRequired: ["decide_claim"],
  approvalTtlMinutes: 60,
  maxResults: 50,
};
const engine = new PolicyEngine(policy);
const claim = { id: "CLM-1", employee: { name: "A", bankAccount: "123-4-56789-0" } };

describe("PolicyEngine.decide", () => {
  it("denies unknown roles (default deny)", () => {
    expect(engine.decide("admin", "get_claim")).toEqual({ kind: "deny", reason: 'Unknown role "admin"' });
  });

  it("denies tools not listed for the role", () => {
    expect(engine.decide("viewer", "decide_claim").kind).toBe("deny");
  });

  it("does not treat inherited object keys as roles", () => {
    expect(engine.decide("constructor", "get_claim").kind).toBe("deny");
    expect(engine.toolsFor("__proto__")).toEqual([]);
  });

  it("marks approval-gated tools", () => {
    expect(engine.decide("analyst", "decide_claim")).toEqual({ kind: "require_approval" });
    expect(engine.decide("analyst", "get_claim")).toEqual({ kind: "allow" });
  });
});

describe("PolicyEngine.redact", () => {
  it("hides fields completely", () => {
    expect(engine.redact("viewer", claim).employee.bankAccount).toBe("[REDACTED]");
  });

  it("keeps only the last 4 digits", () => {
    expect(engine.redact("analyst", claim).employee.bankAccount).toBe("****7890");
  });

  it("never mutates the original object", () => {
    engine.redact("viewer", claim);
    expect(claim.employee.bankAccount).toBe("123-4-56789-0");
  });

  it("ignores paths that do not exist", () => {
    expect(() => engine.redact("analyst", claim)).not.toThrow();
  });
});

describe("loadPolicy", () => {
  it("loads the shipped policy", () => {
    const p = loadPolicy(join(PROJECT_ROOT, "config", "policy.json"));
    expect(Object.keys(p.roles)).toEqual(["viewer", "analyst", "finance_agent"]);
  });

  it("rejects an invalid policy with a readable message", () => {
    const path = join(tempDataDir(), "bad.json");
    writeFileSync(path, JSON.stringify({ version: 1, roles: { viewer: { tools: "everything" } } }));
    expect(() => loadPolicy(path)).toThrow(/Invalid policy file/);
  });
});
