#!/usr/bin/env node
/**
 * Human side of the approval loop. The agent can only *request* a write; a person
 * runs this CLI to approve or reject it, and to check the audit log.
 */
import { reconcile } from "./reconcile.js";
import { parseArgs } from "node:util";
import { DecisionRefused, decideApproval } from "./decisions.js";
import { buildDeps, ensureSeeded, loadFixtureClaims, settingsFromEnv } from "./config.js";

const USAGE = `Usage:
  approvals list [--all]                     Pending requests (or all with --all)
  approvals show <id>                        Full request, including exact arguments
  approvals approve <id> --by <name> [--note <text>]
  approvals reject  <id> --by <name> [--note <text>]
  approvals audit verify                     Check the audit hash chain
  approvals audit tail [n]                   Last n audit entries (default 10)
  approvals audit reconcile                  Check claims.json against the audit log
  approvals seed [--force]                   Load demo claims (--force overwrites)
`;

function main(argv: string[]): number {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      by: { type: "string" },
      note: { type: "string" },
      all: { type: "boolean", default: false },
      force: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const [cmd, arg] = positionals;
  if (values.help || !cmd) {
    process.stdout.write(USAGE);
    return cmd ? 0 : 1;
  }

  const settings = settingsFromEnv();
  const deps = buildDeps(settings);
  const out = (v: unknown) => process.stdout.write((typeof v === "string" ? v : JSON.stringify(v, null, 2)) + "\n");

  switch (cmd) {
    case "seed": {
      if (values.force) {
        deps.claims.replaceAll(loadFixtureClaims());
        out(`Reset demo claims in ${settings.dataDir}`);
      } else {
        out(ensureSeeded(settings.dataDir) ? `Seeded ${settings.dataDir}` : "Data already exists; use --force to reset");
      }
      return 0;
    }
    case "list": {
      const items = deps.approvals.list(values.all ? undefined : "pending");
      if (items.length === 0) return out(values.all ? "No approval requests." : "No pending requests."), 0;
      for (const a of items) {
        out(`${a.id}  ${a.status.padEnd(9)} ${a.tool}  ${JSON.stringify(a.args)}  by ${a.requestedBy}  expires ${a.expiresAt}`);
      }
      return 0;
    }
    case "show": {
      const a = arg && deps.approvals.get(arg);
      if (!a) return out(`Not found: ${arg ?? "(missing id)"}`), 1;
      out(a);
      return 0;
    }
    case "approve":
    case "reject": {
      if (!arg || !values.by) return out(`"${cmd}" needs an id and --by <name>\n\n${USAGE}`), 1;
      try {
        const decided = decideApproval(deps, arg, cmd, values.by, values.note, "cli");
        out(`${decided.id} ${decided.status} by ${decided.decidedBy}. Tell the agent it can continue.`);
        return 0;
      } catch (err) {
        if (err instanceof DecisionRefused) return out(`Refused (${err.code}): ${err.message}`), 1;
        throw err;
      }
    }
    case "audit": {
      if (arg === "verify") {
        const r = deps.audit.verify();
        out(r.ok ? `OK: ${r.entries} entries, chain intact` : `BROKEN at line ${r.brokenAt}: ${r.reason}`);
        return r.ok ? 0 : 1;
      }
      if (arg === "tail") {
        const n = Number.parseInt(positionals[2] ?? "10", 10);
        for (const e of deps.audit.readAll().slice(-n)) {
          out(`#${e.seq} ${e.ts} ${e.actor}/${e.role} ${e.action} -> ${e.outcome}${e.detail ? ` (${e.detail})` : ""}`);
        }
        return 0;
      }
      if (arg === "reconcile") {
        const problems = reconcile(deps.claims.all(), deps.audit.readAll());
        if (problems.length === 0) return out("OK: claims.json matches the audit log"), 0;
        for (const p of problems) {
          out(
            `MISMATCH ${p.claimId} ${p.problem}` +
              (p.expected ? ` expected=${p.expected}` : "") +
              (p.actual ? ` actual=${p.actual}` : "") +
              (p.auditSeq ? ` (audit #${p.auditSeq})` : ""),
          );
        }
        return 1;
      }
      out(USAGE);
      return 1;
    }
    default:
      out(`Unknown command "${cmd}"\n\n${USAGE}`);
      return 1;
  }
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (err) {
  process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
}
