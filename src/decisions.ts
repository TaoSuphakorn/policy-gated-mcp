import { ApprovalError, type ApprovalRequest } from "./approvals.js";
import type { ServerDeps } from "./server.js";

type Deps = Pick<ServerDeps, "approvals" | "claims" | "audit">;

export class DecisionRefused extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = "DecisionRefused";
  }
}

/**
 * The human side of an approval. Used by both the CLI and the web page, so the
 * rules can't drift between them.
 */
export function decideApproval(
  deps: Deps,
  id: string,
  decision: "approve" | "reject",
  by: string,
  note?: string,
  channel: "cli" | "web" = "cli",
): ApprovalRequest {
  const approver = by.trim();
  if (approver.length < 2) throw new DecisionRefused("missing_name", "Enter your name before deciding");

  const req = deps.approvals.get(id);
  if (!req) throw new DecisionRefused("not_found", `Approval ${id} not found`);

  // Early version of the conflict-of-interest rule; the MCP server checks it again at execution time.
  const claimId = typeof req.args.claimId === "string" ? req.args.claimId : undefined;
  const claim = claimId ? deps.claims.get(claimId) : undefined;
  const who = approver.toLowerCase();
  if (decision === "approve" && claim && (who === claim.employee.id.toLowerCase() || who === claim.employee.name.toLowerCase())) {
    throw new DecisionRefused("conflict_of_interest", `${approver} cannot approve an action on their own claim (${claim.id})`);
  }

  let decided: ApprovalRequest;
  try {
    decided = deps.approvals.decide(id, decision === "approve" ? "approved" : "rejected", approver, note?.trim() || undefined);
  } catch (err) {
    if (err instanceof ApprovalError) throw new DecisionRefused(err.code, err.message);
    throw err;
  }

  deps.audit.append({
    actor: approver,
    role: "human-approver",
    action: `approval:${decision}`,
    outcome: "approval_decided",
    args: { approvalId: decided.id, tool: decided.tool, channel, ...decided.args },
    ...(decided.decisionNote ? { detail: decided.decisionNote } : {}),
  });
  return decided;
}
