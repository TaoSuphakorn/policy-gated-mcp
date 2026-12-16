# Security notes

What this server tries to protect against, how, and where it stops.

## Threats and controls

| Threat | Control | Where | Tested |
|---|---|---|---|
| Agent calls a tool it shouldn't | Only allowed tools are registered, and every call is checked against the policy again | `server.ts` `register` / `guarded`, `policy.ts` | `server.e2e.test.ts`, `policy.test.ts` |
| Agent reads data it shouldn't see | Per-role redaction on every claim returned, including lists and search | `policy.ts` `redact` | yes |
| Agent makes a costly change on its own | `decide_claim` only creates a request. A human approves the exact arguments | `approvals.ts`, `server.ts` | yes |
| Prompt injection through data (CLM-1007) | Results are labelled as untrusted text, and writes still need a human whatever the agent "decides" | `server.ts` | yes |
| Approval reused or stretched | Single use, 60-minute expiry, bound to tool + requester + an argument hash | `approvals.ts` `check` | yes |
| Rubber-stamping your own request | Approver can't be the requester; approver can't be the claimant | `approvals.ts` `decide`, `server.ts`, `cli.ts` | yes |
| Stale approval after state changed | Claim status is checked again at execution time | `server.ts` | yes |
| Log edited to hide something | SHA-256 hash chain; server refuses to start on a broken chain | `audit.ts`, `index.ts` | yes |
| Malformed or huge input | Zod schemas on every tool: id formats, string lengths, result limit capped by policy | `server.ts` | yes |
| Calls that never reach tool code go unrecorded | All `tools/call` requests go through our own dispatcher, so unknown tools and invalid arguments are logged as `denied` / `invalid_input` | `server.ts` dispatch | yes |
| Stored XSS on the approval page (claim text, agent reason) | Everything HTML-escaped; no scripts served; CSP `default-src 'none'` | `web.ts` | Playwright |
| Cross-site request to the approval page | Bound to 127.0.0.1; POSTs with a foreign `Origin` are refused | `web.ts` | Playwright |
| Two reviewers deciding the same request | The second decision is refused (`already approved`) | `approvals.ts` | Playwright |
| Direct edit of `claims.json` (reset or flip a decision, or decide a claim without the server) | `audit reconcile` compares each claim with the executed decisions in the audit log. It trusts the log, so run `audit verify` first, and it can't judge claims decided before the log started | `reconcile.ts` | yes |
| Prototype tricks in role names | Roles looked up with `Object.hasOwn` | `policy.ts` | yes |

## Out of scope / known gaps

- **Caller identity is trusted from the environment.** Whoever launches the process picks the role. For anything real, run it over HTTP with authenticated callers (OAuth) and derive the role from the token.
- **The approval CLI and web page have no authentication.** The approver's name is whatever the person types. In production this would be a signed action in an existing approval tool (Slack, a web UI or a ticket), not a local CLI.
- **Whole-file audit rewrite.** Someone with write access to the data directory can rewrite the full log and rebuild a valid chain. Fix: periodically publish the latest hash to a separate append-only store.
- **Concurrent writers.** The JSON stores use atomic writes but no locking. The server and the CLI writing at the same instant can lose one update. A database transaction would fix this.
- **Arguments are logged in full.** Fine for this dataset; with real personal data, the audit args should be redacted too.
- **Data at rest is not encrypted.** It's a demo store.
