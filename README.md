# policy-gated-mcp

An [MCP](https://modelcontextprotocol.io) server that lets an AI agent work with internal company data, with a few guardrails:

- **Least privilege by role.** Each role only sees the tools it's allowed to use, and every call is checked against the policy again.
- **Field redaction.** Sensitive fields (here, bank account numbers) are hidden or masked depending on the role.
- **A human approves every write that matters.** The agent can *ask* to approve or reject a claim. A person has to sign off on those exact arguments before anything changes.
- **Tamper-evident audit log.** Every call goes into a hash-chained log, including denials, calls with invalid arguments, approvals and errors. The server won't start if the chain is broken.

The demo dataset is a set of fictional employee expense claims. All names, accounts and amounts are made up.

```mermaid
sequenceDiagram
    participant A as AI agent
    participant S as policy-gated-mcp
    participant H as Human (web page or CLI)
    participant L as Audit log
    A->>S: decide_claim(CLM-1007, approve, reason)
    S->>L: pending_approval
    S-->>A: PENDING_HUMAN_APPROVAL (apr_1a2b3c4d)
    A-->>H: "Please approve apr_1a2b3c4d"
    H->>S: clicks Approve (or: approvals approve apr_1a2b3c4d --by alice)
    S->>L: approval_decided
    A->>S: decide_claim(same args, approvalId)
    S->>S: check: approved, not expired, same args,<br/>not used, approver ≠ claimant, claim still open
    S->>L: executed
    S-->>A: DONE
```

## Quick start

Requires Node.js 22.12 or newer.

```bash
npm install
npm test          # 65 tests: unit, MCP end-to-end, CLI, and the example agent loop
npm run demo      # builds, then runs the whole approval flow over real stdio
npm run web       # approval page at http://127.0.0.1:4317

npx playwright install chromium
npm run test:e2e  # 9 browser tests: real MCP server + real web page
```

`npm run demo` starts the server as a child process, connects an MCP client, tries to approve a claim whose description contains a prompt-injection attempt, approves it as a human through the CLI, and verifies the audit log at the end.

## Use it from Claude

Build first with `npm run build`. Demo data is seeded into `.data/` on first start.

**Claude Code**

```bash
claude mcp add expense-claims \
  -e PGMCP_ROLE=finance_agent -e PGMCP_ACTOR=claude-agent \
  -- node /absolute/path/to/policy-gated-mcp/dist/index.js
```

**Claude Desktop** (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "expense-claims": {
      "command": "node",
      "args": ["/absolute/path/to/policy-gated-mcp/dist/index.js"],
      "env": { "PGMCP_ROLE": "finance_agent", "PGMCP_ACTOR": "claude-agent" }
    }
  }
}
```

Then ask something like *"Which submitted claims are over 10,000 THB? Approve the training one."* When the agent says it needs approval, open the approval page (`npm run web`) or use the CLI in another terminal:

```bash
npm run approvals -- list
npm run approvals -- show apr_xxxxxxxx
npm run approvals -- approve apr_xxxxxxxx --by alice --note "receipt checked"
```

Then tell the agent to continue.

## Approval page

`npm run web` serves a small page on `127.0.0.1:4317` where a person reviews what the agent asked for and approves or rejects it. It uses the same rules as the CLI, because both call `src/decisions.ts`.

![Pending approval](docs/evidence/01-pending-approval.png)

Anything written by the agent or an employee is shown as text and labelled as untrusted. The page sends no JavaScript and sets a CSP that blocks scripts, and form posts from other origins are refused. The screenshots in [`docs/evidence/`](docs/evidence) come from the Playwright run:

| Screenshot | Case |
|---|---|
| [01](docs/evidence/01-pending-approval.png) | Agent's request with the exact arguments, the claim, and a masked account |
| [02](docs/evidence/02-approved.png) | Approved by a human; the agent then completes |
| [03](docs/evidence/03-audit-log.png) | Audit trail: request → early attempt refused → human decision → executed |
| [04](docs/evidence/04-conflict-of-interest.png) | Employee tries to approve their own claim |
| [05](docs/evidence/05-xss-shown-as-text.png) | HTML and script in claim text and agent reason are shown, not run |
| [06](docs/evidence/06-audit-tampered.png) | One audit line edited → chain shown as broken |

## Agents included

The server itself has no AI in it. Two ready-made agents are included to show how one works with it.

### 1. Claude API agent (`examples/agent/`)

A small terminal chat. Claude picks the tools, and the loop in `loop.ts` runs them against the server and returns the results.

```bash
export ANTHROPIC_API_KEY=sk-ant-...
npm run agent               # model defaults to claude-sonnet-5-5; override with ANTHROPIC_MODEL
```

```
you> Which submitted claims are over 5,000 THB? Approve the training one.
  -> list_claims {"status":"submitted","limit":50}
  -> get_claim {"claimId":"CLM-1004"}
  -> decide_claim {"claimId":"CLM-1004","decision":"approve",...}
claude> I asked for approval apr_xxxxxxxx ...
```

Approve it in another terminal, then type `approved`. What the loop does:

- Converts the MCP tool list into Claude tool definitions, so Claude only knows about the tools the role allows.
- Sends tool errors back marked `is_error`, so the model knows a call failed.
- Stops after 8 model round-trips per turn, so a confused model can't loop forever.

`tests/agent-loop.test.ts` drives this loop with a scripted fake model against the real server, so CI covers it without an API key.

### 2. Claude Code subagent (`.claude/agents/claims-reviewer.md`)

Open the repo in Claude Code after `npm run build`. `.mcp.json` registers the server, and Claude Code asks you to approve it the first time.

- **`claims-reviewer`** can only use the expense-claims tools: no shell and no file access. Its instructions cover treating claim text as data, stopping at `PENDING_HUMAN_APPROVAL`, and what to do with each error code.
- **`/review-claims [focus]`** is a slash command that hands the review to the subagent and gives you back a table plus the exact `npm run approvals` commands to run.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `PGMCP_ROLE` | `viewer` | Role from `config/policy.json` |
| `PGMCP_ACTOR` | `agent` | Name recorded in the audit log for this session |
| `PGMCP_DATA_DIR` | `./.data` | Where claims, approvals and the audit log live |
| `PGMCP_POLICY` | `./config/policy.json` | Policy file |

### Roles in the shipped policy

| Role | Tools | Bank account |
|---|---|---|
| `viewer` | `list_claims`, `get_claim` | hidden |
| `analyst` | + `search_claims`, `claims_summary`, `add_note` | last 4 digits |
| `finance_agent` | + `decide_claim` (human approval required) | last 4 digits |

Anything not listed is denied. `whoami` is always available, so the agent can check what it's allowed to do.

## What the tests cover

| Area | Examples |
|---|---|
| Policy | default deny, unknown roles, `__proto__`/`constructor` as role names, invalid policy file |
| Redaction | hide vs. last-4, in lists too; redacted values never written back to the store |
| Approvals | still pending, rejected, expired, single use, arguments changed after approval, different requester, self-approval |
| Business rules | an employee can't approve their own claim; a claim decided elsewhere after approval can't be decided again |
| Prompt injection | an instruction hidden in claim text still only produces an approval request |
| Failure handling | corrupt data file becomes a clear tool error plus an audit entry; oversized and malformed input rejected |
| Audit | edited, deleted and garbage lines are all detected; `audit reconcile` flags claims whose status no longer matches an executed decision, or that were decided without one |
| CLI | runs as a real child process: conflict-of-interest refusal, approval, audit tail and verify |
| Regressions | consistent `claimId` argument across tools; invalid-argument and not-allowed calls are audited (both found by running a real Claude agent, see [AGENT_LOG](docs/AGENT_LOG.md)) |
| Browser (Playwright) | approve, reject with note, self-approval, conflict of interest, two reviewers racing, stored XSS, prompt-injection label, cross-site post, tampered audit log |

The vitest end-to-end tests connect a real MCP client to the server in memory, so they go through the same protocol path an agent uses. The Playwright tests start the real processes: the MCP server over stdio for the agent side, and the web page in a browser for the human side.

## Project layout

```
src/
  server.ts      MCP tools + the guard every call goes through
  policy.ts      policy file schema, allow/deny/approval decisions, redaction
  approvals.ts   approval requests: create, decide, check, consume
  audit.ts       hash-chained JSONL audit log
  claims.ts      file-backed data store (swap for the real system of record)
  decisions.ts   human decision rules shared by the CLI and the web page
  cli.ts         human side: list / show / approve / reject / audit
  web.ts         human side in a browser: approvals page + audit page
  index.ts       stdio entry point with startup safety checks
e2e/             Playwright tests (real processes)
examples/agent/  Claude API agent (loop.ts is the testable part)
.claude/         Claude Code subagent and /review-claims command
.mcp.json        registers the server for Claude Code in this repo
config/policy.json
fixtures/claims.json
docs/            runbook, security notes, how this was built
```

## Known limitations

This is a demo of the control flow, not a production system. See [docs/SECURITY.md](docs/SECURITY.md) for the full list. The main ones:

- The approval page has no login: approvers type their name. It only listens on localhost.
- Identity comes from environment variables set by whoever starts the server. A real deployment would use authenticated callers, e.g. MCP over HTTP with OAuth.
- Data lives in JSON files with atomic writes. Two processes writing at exactly the same moment can lose an update.
- The audit chain detects edits, but someone who can rewrite the whole file can also rebuild the chain. Shipping the latest hash somewhere else would fix that.

## Docs

- [Runbook](docs/RUNBOOK.md): how to run it, and what to do when something is interrupted or goes wrong
- [Security notes](docs/SECURITY.md): threat model and controls
- [How this was built](docs/AGENT_LOG.md): what was delegated to an AI agent and how it was checked

## License

MIT
