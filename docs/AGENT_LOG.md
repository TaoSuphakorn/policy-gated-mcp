# How this was built

I built this project with an AI agent (Claude, by Anthropic), the same way I work day to day. This page is an honest account of what I delegated, what the agent produced, and how the work was checked.

## What I decided

- The problem: give an agent useful access to internal data without trusting it with writes, sensitive fields or the audit trail.
- The shape of the solution: MCP server in TypeScript, policy file with default deny, human approval bound to exact arguments, hash-chained audit log, and a CLI for the human side.
- The rules that must hold, written as tests: an agent can't approve its own request, an employee can't approve their own claim, an approval can't be reused or stretched, and text inside data can't skip approval.

## What I delegated to the agent

- The first version of all source code, tests, fixtures, the demo script and these docs.
- Reading the MCP SDK's type definitions for the installed version (1.32) to use the current `registerTool` API instead of the deprecated `tool()` overloads.

## Errors caught while building

These were caught before I got the code, by the agent's own test and demo runs:

1. **Wrong expected value in a test.** The summary test expected submitted claims to total 73,820 THB. The test failed with 74,320. Adding up the seven fixtures by hand gave 74,320, so the *test* was wrong, not the code. Fixed the expectation.
2. **Audit entries missing the reason for errors.** Running the real stdio demo showed `decide_claim -> error` with no detail when a handler returned an error instead of throwing. Fixed by extracting the error message into the audit entry, then re-ran the demo to confirm.

## What I checked myself

<!-- TODO(Suphakorn): fill this in with what you actually did. Delete anything you didn't do. -->

- [ ] Read through `server.ts`, `approvals.ts` and `audit.ts` and can explain each check in `ApprovalStore.check`
- [ ] Ran `npm test` and `npm run demo` on my own machine (OS / Node version: ...)
- [ ] Connected it to Claude Desktop or Claude Code and ran a real conversation (what I asked, what happened: ...)
- [ ] Tried to break it on purpose (what I tried, what happened: ...)
- [ ] Found and fixed something myself (what, how I noticed, the commit: ...)

## How long it took

<!-- TODO(Suphakorn): e.g. "First version in one session; X hours reviewing and testing it myself over Y days. I hadn't used the MCP SDK before." -->
