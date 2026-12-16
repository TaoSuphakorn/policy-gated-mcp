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

The regression tests for bugs 1 and 2 (`tests/server.e2e.test.ts`, "regressions found by running a real Claude agent") were run against the old code first and failed there, then passed after the fix.

## What has not been run yet

- `npm run agent` against the real Claude API. The loop is tested with a scripted fake model, but no real API conversation has been run.
- The `claims-reviewer` subagent natively inside a signed-in Claude Code session with `.mcp.json` approved. Its instructions were run as described above, through the bridge.
- The Playwright CI job on GitHub. Locally the tests ran against installed Google Chrome (`PW_CHANNEL=chrome`), because the Playwright browser download wasn't reachable from the build machine.

## What I checked myself

<!-- TODO(Suphakorn): fill this in with what you actually did. Delete anything you didn't do. -->

- [ ] Read through `server.ts`, `approvals.ts` and `audit.ts` and can explain each check in `ApprovalStore.check`
- [ ] Ran `npm test` and `npm run demo` on my own machine (OS / Node version: ...)
- [ ] Reproduced bug 2 on commit `62417c0` and saw it fixed on `main` (what I ran, what I saw: ...)
- [ ] Ran `npm run agent` with my own API key (what I asked, what happened: ...)
- [ ] Ran `/review-claims` in Claude Code (did the subagent stop at the approval step? anything it got wrong: ...)
- [ ] Tried to break it on purpose (what I tried, what happened: ...)
- [ ] Found and fixed something myself (what, how I noticed, the commit: ...)

## How long it took

<!-- TODO(Suphakorn): e.g. "First version in one session; X hours reviewing and testing it myself over Y days. I hadn't used the MCP SDK before." -->
