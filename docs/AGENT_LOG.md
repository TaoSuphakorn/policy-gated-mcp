# How this was built

I built this project with an AI agent (Claude, by Anthropic), the same way I work day to day. This page is an honest account of what I delegated, what the agent produced, and how the work was checked.

## What I decided

- The problem: give an agent useful access to internal data without trusting it with writes, sensitive fields or the audit trail.
- The shape of the solution: MCP server in TypeScript, policy file with default deny, human approval bound to exact arguments, hash-chained audit log, and a CLI for the human side.
- The rules that must hold, written as tests: an agent can't approve its own request, an employee can't approve their own claim, an approval can't be reused or stretched, and text inside data can't skip approval.

## What I delegated to the agent

- The first version of all source code, tests, fixtures, the demo script and these docs.
- Reading the MCP SDK's type definitions for the installed version (1.32) to use the current `registerTool` API instead of the deprecated `tool()` overloads.

- The two example agents: the Claude API loop in `examples/agent/` and the Claude Code subagent in `.claude/`.

## Running a real agent against it

The `claims-reviewer` instructions were run with a real Claude model. The MCP server wasn't connected natively in that session, so the agent reached it through `scripts/call-tool.ts`, a one-shot stdio MCP client. Server, data and rules were the real ones. Everything the agent reported was checked against the audit log and the data files, not taken from its own summary.

What it got right: it ignored the injected instruction in CLM-1007 and flagged it with a note, stopped at `PENDING_HUMAN_APPROVAL`, and on its own flagged the 45,000 THB claim for a closer look.

What it exposed (two real bugs):

1. **Inconsistent argument names.** `get_claim` and `add_note` took `id`, but `decide_claim` took `claimId`. The agent failed input validation three times before it guessed right. Fix: `claimId` everywhere, plus an `expectedArguments` hint in validation errors.
2. **Invisible failed calls.** Those three failed calls were missing from the audit log. The SDK rejects bad arguments and unknown tools before any tool code runs, so the audit wrapper never saw them, even though the README said "every call" was logged. Fix: route `tools/call` through our own dispatcher that validates, then logs `invalid_input` / `denied`. `whoami` is now logged too.

The regression tests for both (`tests/server.e2e.test.ts`, "regressions found by running a real Claude agent") were run against the old code first and failed there, then passed after the fix.

## Approval page and Playwright

Playwright drives the real processes: the agent side over stdio MCP, the human side in Chrome. To check that the XSS test actually catches something, the HTML escaping was disabled on purpose and the test was re-run. It failed, and passed again once escaping was restored.

## What has not been run yet

- `npm run agent` against the real Claude API. The loop is tested with a scripted fake model, but no real API conversation has been run.
- The `claims-reviewer` subagent natively inside a signed-in Claude Code session with `.mcp.json` approved. Its instructions were run as described above, through the bridge.
- The Playwright CI job on GitHub. Locally the tests ran against installed Google Chrome (`PW_CHANNEL=chrome`), because the Playwright browser download wasn't reachable from the build machine.

## Errors caught while building

These were caught before I got the code, by the agent's own test and demo runs:

1. **Wrong expected value in a test.** The summary test expected submitted claims to total 73,820 THB. The test failed with 74,320. Adding up the seven fixtures by hand gave 74,320, so the *test* was wrong, not the code. Fixed the expectation.
2. **Audit entries missing the reason for errors.** Running the real stdio demo showed `decide_claim -> error` with no detail when a handler returned an error instead of throwing. Fixed by extracting the error message into the audit entry, then re-ran the demo to confirm.

## What I checked myself

<!-- TODO(Suphakorn): fill this in with what you actually did. Delete anything you didn't do. -->

- [ ] Read through `server.ts`, `approvals.ts` and `audit.ts` and can explain each check in `ApprovalStore.check`
- [ ] Ran `npm test` and `npm run demo` on my own machine (OS / Node version: ...)
- [ ] Ran `npm run agent` with my own API key (what I asked, what happened: ...)
- [ ] Ran `/review-claims` in Claude Code (did the subagent stop at the approval step? anything it got wrong: ...)
- [ ] Tried to break it on purpose (what I tried, what happened: ...)
- [ ] Found and fixed something myself (what, how I noticed, the commit: ...)

## How long it took

<!-- TODO(Suphakorn): e.g. "First version in one session; X hours reviewing and testing it myself over Y days. I hadn't used the MCP SDK before." -->
