import { createHash, randomUUID } from "node:crypto";
import type { Clock } from "./domain.js";
import { canonicalJson } from "./audit.js";
import { readJson, writeJsonAtomic } from "./fsutil.js";

export type ApprovalStatus = "pending" | "approved" | "rejected" | "consumed";

export interface ApprovalRequest {
  id: string;
  tool: string;
  /** The exact arguments the agent asked for. The human approves these, not "anything for this tool". */
  args: Record<string, unknown>;
  argsHash: string;
  requestedBy: string;
  requestedAt: string;
  expiresAt: string;
  status: ApprovalStatus;
  decidedBy?: string;
  decidedAt?: string;
  decisionNote?: string;
  consumedAt?: string;
}

export function hashArgs(args: Record<string, unknown>): string {
  return createHash("sha256").update(canonicalJson(args)).digest("hex");
}

/** Why an approval could not be used. Each reason is a distinct, testable failure. */
export type RedeemFailure =
  | "not_found"
  | "wrong_tool"
  | "still_pending"
  | "rejected"
  | "already_used"
  | "expired"
  | "args_changed"
  | "different_requester";

export class ApprovalError extends Error {
  constructor(public readonly code: RedeemFailure | "invalid_decision", message: string) {
    super(message);
    this.name = "ApprovalError";
  }
}

export class ApprovalStore {
  constructor(
    private readonly path: string,
    private readonly clock: Clock,
    private readonly ttlMs: number,
  ) {}

  private load(): ApprovalRequest[] {
    return readJson<ApprovalRequest[]>(this.path, []);
  }

  private save(all: ApprovalRequest[]): void {
    writeJsonAtomic(this.path, all);
  }

  list(status?: ApprovalStatus): ApprovalRequest[] {
    const now = this.clock().getTime();
    return this.load().filter((a) => {
      if (!status) return true;
      if (status === "pending") return a.status === "pending" && Date.parse(a.expiresAt) > now;
      return a.status === status;
    });
  }

  get(id: string): ApprovalRequest | undefined {
    return this.load().find((a) => a.id === id);
  }

  create(tool: string, args: Record<string, unknown>, requestedBy: string): ApprovalRequest {
    const now = this.clock();
    const req: ApprovalRequest = {
      id: `apr_${randomUUID().slice(0, 8)}`,
      tool,
      args,
      argsHash: hashArgs(args),
      requestedBy,
      requestedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + this.ttlMs).toISOString(),
      status: "pending",
    };
    this.save([...this.load(), req]);
    return req;
  }

  /**
   * Called by a human through the CLI. Separation of duties: the person approving
   * cannot be the actor who requested the action.
   */
  decide(id: string, decision: "approved" | "rejected", decidedBy: string, note?: string): ApprovalRequest {
    const all = this.load();
    const req = all.find((a) => a.id === id);
    if (!req) throw new ApprovalError("not_found", `Approval ${id} not found`);
    if (req.status !== "pending") throw new ApprovalError("invalid_decision", `Approval ${id} is already ${req.status}`);
    if (Date.parse(req.expiresAt) <= this.clock().getTime()) {
      throw new ApprovalError("expired", `Approval ${id} expired at ${req.expiresAt}`);
    }
    if (decidedBy.trim().toLowerCase() === req.requestedBy.trim().toLowerCase()) {
      throw new ApprovalError("invalid_decision", `"${decidedBy}" requested this action and cannot also decide it`);
    }
    req.status = decision;
    req.decidedBy = decidedBy;
    req.decidedAt = this.clock().toISOString();
    if (note) req.decisionNote = note;
    this.save(all);
    return req;
  }

  /**
   * Checks an approval without using it. The caller runs its own checks against
   * live data and then calls `consume`. Approvals are single use.
   */
  check(id: string, tool: string, args: Record<string, unknown>, requestedBy: string): ApprovalRequest {
    const req = this.get(id);
    if (!req) throw new ApprovalError("not_found", `Approval ${id} not found`);
    if (req.tool !== tool) throw new ApprovalError("wrong_tool", `Approval ${id} is for "${req.tool}", not "${tool}"`);
    if (req.requestedBy !== requestedBy) {
      throw new ApprovalError("different_requester", `Approval ${id} was requested by "${req.requestedBy}"`);
    }
    if (req.status === "consumed") throw new ApprovalError("already_used", `Approval ${id} has already been used`);
    if (req.status === "rejected") {
      throw new ApprovalError("rejected", `Approval ${id} was rejected by ${req.decidedBy}${req.decisionNote ? `: ${req.decisionNote}` : ""}`);
    }
    if (Date.parse(req.expiresAt) <= this.clock().getTime()) {
      throw new ApprovalError("expired", `Approval ${id} expired at ${req.expiresAt}; request a new one`);
    }
    if (req.status === "pending") throw new ApprovalError("still_pending", `Approval ${id} is still waiting for a human`);
    if (req.argsHash !== hashArgs(args)) {
      throw new ApprovalError("args_changed", `Arguments differ from what was approved in ${id}; request a new approval`);
    }
    return req;
  }

  consume(id: string): void {
    const all = this.load();
    const req = all.find((a) => a.id === id);
    if (!req || req.status !== "approved") throw new ApprovalError("already_used", `Approval ${id} cannot be consumed`);
    req.status = "consumed";
    req.consumedAt = this.clock().toISOString();
    this.save(all);
  }
}
