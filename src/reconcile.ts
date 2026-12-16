import type { AuditEntry } from "./audit.js";
import type { Claim, ClaimStatus } from "./domain.js";

export interface Mismatch {
  claimId: string;
  /**
   * status_changed: the server executed a decision, but claims.json now shows another status.
   * missing_claim: the server executed a decision for a claim that is no longer in claims.json.
   * decided_outside_server: the claim was decided after the audit log started, with no executed entry.
   */
  problem: "status_changed" | "missing_claim" | "decided_outside_server";
  /** Status the audit log says the claim should have. */
  expected?: ClaimStatus;
  /** Status claims.json shows now. */
  actual?: ClaimStatus;
  /** seq of the executed audit entry the check relied on. */
  auditSeq?: number;
}

/**
 * Compares claims.json with the audit log and returns every claim that doesn't match,
 * sorted by claimId. Run the hash-chain check (`AuditLog.verify`) first: this trusts the log.
 */
export function reconcile(claims: Claim[], entries: AuditEntry[]): Mismatch[] {
 // Last executed decision per claim, from the audit log.
  const decided = new Map<string, { expected: ClaimStatus; seq: number }>();
  for (const e of entries) {
    if (e.action !== "decide_claim" || e.outcome !== "executed") continue;
    const args = e.args as { claimId: string; decision: string };
    decided.set(args.claimId, { expected: args.decision === "approve" ? "approved" : "rejected", seq: e.seq });
  }

  const out: Mismatch[] = [];

  // Rule A: every executed decision must still show in claims.json.
  for (const [claimId, { expected, seq }] of decided) {
    const claim = claims.find((c) => c.id === claimId);
    if (!claim) out.push({ claimId, problem: "missing_claim", expected, auditSeq: seq });
    else if (claim.status !== expected) out.push({ claimId, problem: "status_changed", expected, actual: claim.status, auditSeq: seq });
  }

  // Rule B: a decision made after the log started must have an executed entry.
  const logStart = entries[0]?.ts;
  if (logStart) {
    for (const c of claims) {
      if (c.status !== "submitted" && !decided.has(c.id) && c.decidedAt && c.decidedAt >= logStart) {
        out.push({ claimId: c.id, problem: "decided_outside_server", actual: c.status });
      }
    }
  }

  return out.sort((a, b) => a.claimId.localeCompare(b.claimId));
}
