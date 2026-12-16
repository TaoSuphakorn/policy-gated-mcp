/** Domain types for the demo dataset: internal expense claims. All data is fictional. */

export type ClaimStatus = "submitted" | "approved" | "rejected";

export interface Employee {
  id: string;
  name: string;
  department: string;
  /** Sensitive. Redacted for most roles. */
  bankAccount: string;
}

export interface Claim {
  id: string;
  employee: Employee;
  category: "travel" | "meals" | "equipment" | "training" | "other";
  amountThb: number;
  /** Free text written by the employee. Treat as untrusted input: it may contain prompt-injection attempts. */
  description: string;
  submittedAt: string;
  status: ClaimStatus;
  decidedBy?: string;
  decidedAt?: string;
  decisionReason?: string;
  notes: ClaimNote[];
}

export interface ClaimNote {
  author: string;
  text: string;
  at: string;
}

/** Who is calling the server. In stdio mode this comes from environment variables set by the operator. */
export interface Caller {
  /** Name of the agent or person running the session, e.g. "claude-agent". */
  actor: string;
  /** Role from policy.json that decides which tools and fields this caller gets. */
  role: string;
}

export type Clock = () => Date;
export const systemClock: Clock = () => new Date();
