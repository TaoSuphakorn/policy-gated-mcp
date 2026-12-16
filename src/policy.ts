import { readFileSync } from "node:fs";
import { z } from "zod";

/**
 * The policy file is the single place that says what each role may do.
 * Anything not listed is denied (default deny).
 */
const RedactionMode = z.enum(["hide", "last4"]);

const RoleSchema = z.object({
  description: z.string().optional(),
  tools: z.array(z.string()),
  /** Dot paths into a claim, e.g. "employee.bankAccount". */
  redact: z.record(z.string(), RedactionMode).default({}),
});

export const PolicySchema = z.object({
  version: z.literal(1),
  roles: z.record(z.string(), RoleSchema),
  /** Tools that never run on the agent's say-so alone: a human must approve each call. */
  approvalRequired: z.array(z.string()).default([]),
  approvalTtlMinutes: z.number().int().positive().default(60),
  maxResults: z.number().int().positive().max(500).default(50),
});

export type Policy = z.infer<typeof PolicySchema>;
export type RedactionModeT = z.infer<typeof RedactionMode>;

export function loadPolicy(path: string): Policy {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new Error(`Cannot read policy file ${path}: ${String(err)}`);
  }
  const parsed = PolicySchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Invalid policy file ${path}:\n${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}

export type Decision =
  | { kind: "allow" }
  | { kind: "require_approval" }
  | { kind: "deny"; reason: string };

export class PolicyEngine {
  constructor(private readonly policy: Policy) {}

  get maxResults(): number {
    return this.policy.maxResults;
  }

  get approvalTtlMs(): number {
    return this.policy.approvalTtlMinutes * 60_000;
  }

  hasRole(role: string): boolean {
    return Object.hasOwn(this.policy.roles, role);
  }

  /** Tools a role may see. The server only registers these, so the agent never learns about the rest. */
  toolsFor(role: string): string[] {
    return this.hasRole(role) ? [...this.policy.roles[role]!.tools] : [];
  }

  /** Checked again on every call, even for registered tools (defense in depth). */
  decide(role: string, tool: string): Decision {
    if (!this.hasRole(role)) return { kind: "deny", reason: `Unknown role "${role}"` };
    if (!this.policy.roles[role]!.tools.includes(tool)) {
      return { kind: "deny", reason: `Role "${role}" is not allowed to call "${tool}"` };
    }
    if (this.policy.approvalRequired.includes(tool)) return { kind: "require_approval" };
    return { kind: "allow" };
  }

  /** Returns a deep copy with sensitive fields masked for this role. Never mutates the input. */
  redact<T>(role: string, value: T): T {
    const rules = this.hasRole(role) ? this.policy.roles[role]!.redact : {};
    const copy = structuredClone(value);
    for (const [path, mode] of Object.entries(rules)) {
      applyRedaction(copy as Record<string, unknown>, path.split("."), mode);
    }
    return copy;
  }
}

function applyRedaction(obj: Record<string, unknown>, keys: string[], mode: RedactionModeT): void {
  const [head, ...rest] = keys;
  if (head === undefined || obj === null || typeof obj !== "object" || !(head in obj)) return;
  if (rest.length > 0) {
    applyRedaction(obj[head] as Record<string, unknown>, rest, mode);
    return;
  }
  const v = obj[head];
  if (mode === "hide" || typeof v !== "string") {
    obj[head] = "[REDACTED]";
  } else {
    const digits = v.replace(/\D/g, "");
    obj[head] = digits.length >= 4 ? `****${digits.slice(-4)}` : "[REDACTED]";
  }
}
