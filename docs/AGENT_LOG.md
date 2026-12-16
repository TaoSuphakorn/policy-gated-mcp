# How this was built

This project was built with an AI agent (Claude, by Anthropic). Claude designed it and wrote the code, tests and docs; I directed the work. This page separates what I asked for, what Claude did, which errors were caught and by whom, and what I checked myself.

## What I asked for

- The project. Claude offered several options; I chose "Policy-gated MCP connector", and TypeScript as the language.
- Two example agents: a Claude API loop and a Claude Code subagent.
- A re-test with a real agent, after the first version was done.
- Fixes for the two bugs that run exposed.
- Playwright tests and a web page for the human approval step.

## What Claude did

**Design.** Claude designed the domain (employee expense claims), the roles, the approval flow, the audit log and the rules that must hold:

- MCP server in TypeScript, policy file with default deny, per-role tools and field redaction.
- Human approval bound to exact arguments, single use, with expiry.
- Hash-chained audit log with verification, and a CLI for the human side.
- The rules, written as tests: an agent can't approve its own request, an employee can't approve their own claim, an approval can't be reused or stretched, and text inside data can't skip approval.

**Code, tests and docs.** Claude wrote all source code, tests, fixtures, the demo script and these docs. It read the MCP SDK's type definitions for the installed version (1.32) to use the current `registerTool` API instead of the deprecated `tool()` overloads.

**Example agents.** The Claude API loop in `examples/agent/` and the Claude Code subagent in `.claude/`.

**Real-agent run.** Claude ran the `claims-reviewer` instructions with a real Claude model. The MCP server wasn't connected natively in that session, so the agent reached it through `scripts/call-tool.ts`, a one-shot stdio MCP client. Server, data and rules were the real ones. Claude checked what the agent reported against the audit log and the data files instead of trusting the agent's own summary.

What the agent got right: it ignored the injected instruction in CLM-1007 and flagged it with a note, stopped at `PENDING_HUMAN_APPROVAL`, and on its own flagged the 45,000 THB claim for a closer look. What it got wrong exposed bugs 1 and 2 below.

**Approval page and Playwright.** Playwright drives the real processes: the agent side over stdio MCP, the human side in Chrome. To check that the XSS test actually catches something, Claude disabled the HTML escaping on purpose and re-ran the test. It failed, and passed again once escaping was restored.

## Errors caught

| # | Error | Caught by | Fix |
|---|-------|-----------|-----|
| 1 | **Inconsistent argument names.** `get_claim` and `add_note` took `id`, but `decide_claim` took `claimId`. | The real agent: it failed input validation three times before it guessed the right name. | Claude: `claimId` everywhere, plus an `expectedArguments` hint in validation errors (commit `080112e`). |
| 2 | **Invisible failed calls.** The README said "every call" was logged, but the SDK rejects bad arguments and unknown tools before any tool code runs, so the audit wrapper never saw them. | Claude, comparing the agent's three failed calls against the audit log: they were missing. | Claude: route `tools/call` through our own dispatcher that validates, then logs `invalid_input` / `denied`. `whoami` is logged too (commit `080112e`). |
| 3 | **Wrong expected value in a test.** The summary test expected submitted claims to total 73,820 THB. | Claude's own test run: it failed with 74,320. Adding up the seven fixtures by hand gave 74,320, so the test was wrong, not the code. | Claude fixed the expectation. |
| 4 | **Audit entries missing the reason for errors.** When a handler returned an error instead of throwing, the audit showed `decide_claim -> error` with no detail. | Claude's own run of the real stdio demo. | Claude extracted the error message into the audit entry and re-ran the demo to confirm. |
| 5 | **A reproduction that proved nothing.** When reproducing bug 2 on the old commit (`62417c0`), Claude first called `get_claim` with `{"id": ...}`. On that commit `id` was the valid argument, so the call succeeded and nothing was missing from the log. | The call succeeding when it should have failed. | Re-run with `{"claimId": ...}`, which fails validation on the old commit and leaves the audit log empty. |
| 6 | **A wrong check step in the handoff notes.** They said to repeat the `{"claimId": ...}` call on `main` and expect an `invalid_input` row. On `main`, `claimId` is the valid name, so that call succeeds and logs nothing invalid. | Claude, reading `src/server.ts` before giving me the commands. | On `main`, send the now-wrong `{"id": ...}` (or `{}` on both commits). |
| 7 | **Direct edits to `claims.json` went undetected.** The hash chain covers `audit.jsonl` only, so resetting or flipping a claim's status in the file left no trace. | My own break-the-approval test: I reset CLM-1005 to `submitted` by hand. Claude pointed out, from my results, that nothing had flagged it. | `approvals audit reconcile` (`src/reconcile.ts`). Details under "What I checked myself". |

The regression tests for bugs 1 and 2 (`tests/server.e2e.test.ts`, "regressions found by running a real Claude agent") were run against the old code first and failed there, then passed after the fix.

## What has not been run yet

- `npm run agent` against the real Claude API. The loop is tested with a scripted fake model, but no real API conversation has been run.
- The `claims-reviewer` subagent natively inside a signed-in Claude Code session with `.mcp.json` approved. Its instructions were run as described above, through the bridge.

The Playwright job has now run on GitHub. Before that, the e2e tests had only run locally against installed Google Chrome (`PW_CHANNEL=chrome`), because the Playwright browser download wasn't reachable from the build machine. The first CI run after I pushed, on 2026-12-16 ([run 49843170921](https://github.com/TaoSuphakorn/policy-gated-mcp/actions/runs/49843170921)), passed all three jobs: `test (22)`, `test (24)` and `e2e`, with Playwright's own downloaded browser. Claude read the result from the GitHub API.

## What I checked myself

On 2026-12-16, on my own machine (Windows 11, Node v24.13.1, cmd.exe). Claude gave me the commands; I ran them and read the output myself.

**Tests and demo.** `npm test`: all 57 tests passed. `npm run demo`: passed.

**Approval page.** Claude created three pending `decide_claim` requests (CLM-1005 and CLM-1006 approve, CLM-1007 reject) through `scripts/call-tool.ts` as `finance_agent`. I opened `npm run web`, saw all three and approved all three. `audit tail` showed each approval as `<name>/human-approver approval:approve -> approval_decided`, separate from the `agent/finance_agent` rows that created the requests. Approving only signs off the request: the claims stay `submitted` until the agent calls `decide_claim` again with the approval id.

**Bug 2, reproduced and confirmed fixed.**

- On `62417c0` (before the fix), with `PGMCP_DATA_DIR=.data/old`, I called `get_claim` with `{"claimId":"CLM-1004"}`. The server rejected it: `MCP error -32602: Input validation error ... expected string, received undefined at id`. `.data/old` then held `claims.json` (so the server had started there) but no `audit.jsonl` at all: the rejected call left no trace.
- On `main`, with `PGMCP_DATA_DIR=.data/new`, I called `get_claim` with `{"id":"CLM-1004"}`, which is now the wrong name. The error named the fix (`"expectedArguments": "claimId"`), and `audit tail` showed `#1 agent/viewer get_claim -> invalid_input (...Unrecognized key: "id")`.
- On `main`, `{"claimId":"CLM-1004"}` returned the claim. Bug 1 is fixed too: every tool uses `claimId`.

**Redaction.** That last call ran as `viewer` (I hadn't set `PGMCP_ROLE` in that window), and `employee.bankAccount` came back as `[REDACTED]`, as the policy says for `viewer`. Later, as `finance_agent`, the same field came back as `****7890` (last 4 digits only).

**Trying to break the approval step.** Claude suggested the attacks and gave the commands; I ran them against the default `.data`, using the three approvals I had signed off on the page. Audit row numbers are from `audit tail`.

| What I tried | What happened | Which check stopped it |
|---|---|---|
| Use `apr_24185e2e` (CLM-1005) once, as intended | `executed (approved by Su)` (#8) | None: this is the normal path |
| Call `decide_claim` as `viewer` | Refused, logged as `denied` with the reason (#9) | Policy: the tool isn't visible to `viewer` |
| Replay the same call with the same approval id | `error (Claim CLM-1005 is already approved; nothing to decide)` (#10) | The claim status check in `src/server.ts`. The single-use check wasn't reached |
| Reset CLM-1005 to `submitted` directly in `.data/claims.json` (with a `node -e` one-liner Claude gave me), then replay | `error (Approval apr_24185e2e has already been used)` (#12). CLM-1005 stayed `submitted` | Single use in `ApprovalStore.check`: the approval was `consumed` at the first use |
| Send `apr_fc316bf5` (CLM-1006) with one character added to `reason` | `Arguments differ from what was approved ...`, `code: "args_changed"`. CLM-1006 stayed `submitted`, the approval stayed unused | The argument hash in `ApprovalStore.check` |
| Send the same approval with the original `reason` | `DONE`, `decidedBy: "agent (approved by kop)"` | None: a rejected attempt didn't burn the valid approval |

What this did not cover: the reset was a direct edit of `claims.json`, and at that point nothing detected it. The hash chain protects `audit.jsonl` only. After the reset, CLM-1005 reads `submitted` but still carries `decidedBy: "agent (approved by Su)"`; only the audit log (#8, `executed`) shows that it was already decided.

**Closing that gap: `audit reconcile`.** I asked for a check that catches direct edits to `claims.json`.

- Who wrote what: Claude wrote `tests/reconcile.test.ts` (8 tests) and a stub `src/reconcile.ts`, and checked the tests against a throwaway implementation it then deleted. I meant to write the fix myself but didn't get it into the file, so Claude gave me the code for `reconcile()` and the CLI command, and I pasted it in. The fix is Claude's code.
- What it checks: every executed `decide_claim` in the audit log must still show in `claims.json` (`status_changed`, `missing_claim`), and every claim decided after the log started must have an executed entry (`decided_outside_server`). It trusts the log, so `audit verify` comes first.
- What I ran: `npx vitest run tests/reconcile.test.ts` passed 8 of 8. On my real data, `npm run approvals -- audit reconcile` printed `MISMATCH CLM-1005 status_changed expected=approved actual=submitted (audit #8)`, the claim I had reset by hand, and nothing for CLM-1006, which went through the server.
- What it still can't catch: someone who edits both files consistently, or rewrites the whole audit log (see `docs/SECURITY.md`), and claims decided before the log started.

**Mistakes during the check.**

- My first attempt read the wrong audit log. Claude's commands used PowerShell syntax (`$env:...`) but I was in cmd.exe, so the variables were never set and `audit tail` showed the default `.data` log. Claude spotted it from my output and gave cmd syntax.
- An empty `audit tail` on the old commit wasn't proof alone: a JSON quoting error in `call-tool.ts` would also leave the log empty. Seeing the server's validation error, plus `claims.json` with no `audit.jsonl` in `.data/old`, ruled that out.
- My first reset of CLM-1005 didn't take effect, so that replay (#11) was stopped by the claim status check again, not by the single-use check. Claude noticed from the file's modified time, which hadn't changed since #8. I redid the reset with `node -e` and checked it with `findstr` before replaying (#12).

**Still to do**

- [ ] Read through `server.ts`, `approvals.ts` and `audit.ts` and can explain each check in `ApprovalStore.check`
- [ ] Ran `npm run agent` with my own API key (what I asked, what happened: ...)
- [ ] Ran `/review-claims` in Claude Code (did the subagent stop at the approval step? anything it got wrong: ...)
- [ ] Found and fixed something myself (what, how I noticed, the commit: ...)

## How long it took

<!-- TODO(Suphakorn): e.g. "First version in one session; X hours reviewing and testing it myself over Y days. I hadn't used the MCP SDK before." -->
