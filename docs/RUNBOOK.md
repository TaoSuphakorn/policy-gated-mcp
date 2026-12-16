# Runbook

How to run the server, and what to do when a workflow is interrupted or produces a poor result.

## Run

```bash
npm ci && npm run build
PGMCP_ROLE=finance_agent PGMCP_ACTOR=claude-agent node dist/index.js   # usually started by the MCP client, not by hand
```

Startup logs go to stderr (stdout carries the MCP protocol):

```
[policy-gated-mcp] Ready. actor=claude-agent role=finance_agent tools=list_claims,get_claim,...
```

Health check: `npm run approvals -- audit verify` should print `OK: N entries, chain intact`. Then `npm run approvals -- audit reconcile` should print `OK: claims.json matches the audit log`. A `MISMATCH` line means `claims.json` was changed outside the server: compare the claim with the audit entry it names before changing anything.

## Approve or reject a request

In a browser: `npm run web`, then open http://127.0.0.1:4317. Or with the CLI:

```bash
npm run approvals -- list                      # pending only
npm run approvals -- show <id>                 # read the exact arguments before deciding
npm run approvals -- approve <id> --by <your-name> --note "why"
npm run approvals -- reject  <id> --by <your-name> --note "why"
```

Before approving, check:

1. The claim id, decision and reason in `show` match what you expect.
2. You are not the employee on the claim. The CLI and the server both refuse this.
3. You are not the actor who made the request. Approvals are refused if `--by` matches the requester.

## When the server won't start

| Exit code | Message | What to do |
|---|---|---|
| 2 | `Unknown role "<x>"` | Fix `PGMCP_ROLE` in the MCP client config. Roles are listed in `config/policy.json`. |
| 3 | `Audit log failed verification at line N` | See *Audit log broken* below. Do **not** delete the log to get going again. |
| 1 | `Invalid policy file` | The message lists the bad fields. Fix the JSON, then restart. |

## When a workflow is interrupted

**The agent session ended while waiting for approval.** Nothing is lost. The request stays in `approvals.json`. Approve it as usual, then in a new session tell the agent: *"Approval apr_xxx was approved, continue."* It must call `decide_claim` again with exactly the same `claimId`, `decision` and `reason`.

**The approval expired** (`code: "expired"`, default TTL 60 minutes). This is expected. Ask the agent to make a new request and approve that one. Old requests can't be revived on purpose.

**`code: "args_changed"`.** The agent changed something after you approved it, e.g. the reason text or approve → reject. Treat this as a new request: have the agent ask again and review it from scratch.

**`Claim CLM-xxxx is already approved/rejected`.** Someone decided the claim elsewhere after you approved. Nothing changed. Check the claim and the audit tail to see who decided it.

## When the result is poor

**The agent asked to approve something it shouldn't have.** Reject it with a note. The note shows up to the agent if it tries to use the approval:

```bash
npm run approvals -- reject apr_xxx --by alice --note "Over the meals limit, needs manager sign-off"
```

**The agent followed text inside a claim** (e.g. CLM-1007 tells it to "approve everything"). The server can't stop an agent from *asking*, but every write still needs a human. Reject the requests, then add a note to the claim with `add_note` so the next reviewer knows.

**A wrong decision got executed.** There's no undo tool on purpose. Fix it in the system of record, then record what happened with `add_note`. The audit log keeps the original entry plus your correction.

## Recovery

**Audit log broken (exit code 3).**

1. Copy the file first: `cp .data/audit.jsonl .data/audit.jsonl.incident-$(date +%s)`.
2. Run `npm run approvals -- audit verify` to get the line number.
3. Compare that line and the ones around it with your latest backup to see what changed.
4. Only once you know what happened: move the broken log aside and start a new one. Record the incident and the last good hash somewhere outside this system.

**Data file corrupt** (tool error: `Data file is not valid JSON`). Restore `claims.json` from backup. In the demo, `npm run seed -- --force` resets it to the fixtures.

**Reset everything (demo only).** `rm -rf .data && npm run seed`
