#!/usr/bin/env node
/**
 * Approval page: the human side of the loop in a browser instead of the CLI.
 *
 *   npm run web            -> http://127.0.0.1:4317
 *
 * Listens on localhost only. Same rules as the CLI (both call decideApproval).
 * Everything that came from an agent or an employee is HTML-escaped before it is shown.
 */
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { pathToFileURL } from "node:url";
import type { ApprovalRequest } from "./approvals.js";
import type { AuditEntry } from "./audit.js";
import { buildDeps, ensureSeeded, settingsFromEnv } from "./config.js";
import { DecisionRefused, decideApproval } from "./decisions.js";
import type { Claim } from "./domain.js";
import type { ServerDeps } from "./server.js";

type Deps = Pick<ServerDeps, "approvals" | "claims" | "audit" | "clock">;

export function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
const h = escapeHtml;

const thb = (n: number) => `${n.toLocaleString("en-US")} THB`;
const last4 = (acct: string) => `****${acct.replace(/\D/g, "").slice(-4)}`;

const STYLE = `
*{box-sizing:border-box}body{margin:0;font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:#1c2333;background:#f4f6fa}
header{background:#1d2b4f;color:#fff;padding:14px 28px;display:flex;gap:24px;align-items:baseline}
header h1{font-size:17px;margin:0}header a{color:#c9d6f2;text-decoration:none}header a:hover{color:#fff}
main{max-width:920px;margin:24px auto;padding:0 20px}
.flash{padding:10px 14px;border-radius:8px;margin-bottom:16px}.ok{background:#e3f4e8;color:#165c2c}.err{background:#fde8e8;color:#8a1c1c}
.card{background:#fff;border:1px solid #dde3ee;border-radius:12px;padding:18px 20px;margin-bottom:16px}
.row{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap}.muted{color:#5d6b85;font-size:13px}
.ask{font-size:17px;margin:8px 0}.badge{display:inline-block;padding:2px 8px;border-radius:6px;font-weight:600;font-size:13px}
.approve{background:#e3f4e8;color:#165c2c}.reject{background:#fde8e8;color:#8a1c1c}.consumed,.approved{background:#e7edf9;color:#1d2b4f}.pending,.submitted{background:#fff4d6;color:#7a5200}
dl{display:grid;grid-template-columns:140px 1fr;gap:4px 12px;margin:12px 0}dt{color:#5d6b85}dd{margin:0}
.untrusted{border-left:3px solid #e0a100;background:#fffaf0;padding:8px 12px;border-radius:4px;white-space:pre-wrap;word-break:break-word}
.untrusted small{display:block;color:#7a5200;font-size:12px;margin-bottom:4px}
form{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:12px}
input{padding:8px 10px;border:1px solid #c5cedd;border-radius:8px;font:inherit}input[name=note]{flex:1;min-width:200px}
button{padding:8px 16px;border:0;border-radius:8px;font:inherit;font-weight:600;cursor:pointer}
button.approve{background:#1f7a3d;color:#fff}button.reject{background:#b42323;color:#fff}
table{width:100%;border-collapse:collapse;background:#fff;font-size:13px}th,td{text-align:left;padding:6px 8px;border-bottom:1px solid #e6eaf2;vertical-align:top}
.chain{font-weight:600;padding:10px 14px;border-radius:8px;margin-bottom:16px}
`;

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${h(title)}</title><style>${STYLE}</style></head><body>
<header><h1>policy-gated-mcp</h1><a href="/" data-testid="nav-approvals">Approvals</a><a href="/audit" data-testid="nav-audit">Audit log</a></header>
<main>${body}</main></body></html>`;
}

function flash(url: URL): string {
  const ok = url.searchParams.get("ok");
  const err = url.searchParams.get("err");
  if (ok) return `<div class="flash ok" data-testid="flash-ok">${h(ok)}</div>`;
  if (err) return `<div class="flash err" data-testid="flash-err">${h(err)}</div>`;
  return "";
}

function claimDetails(c: Claim | undefined): string {
  if (!c) return `<p class="muted">Claim not found.</p>`;
  const notes = c.notes.length
    ? c.notes.map((n) => `<div class="untrusted"><small>Note by ${h(n.author)}</small>${h(n.text)}</div>`).join("")
    : `<span class="muted">none</span>`;
  return `<dl>
<dt>Employee</dt><dd>${h(c.employee.name)} (${h(c.employee.id)}), ${h(c.employee.department)}</dd>
<dt>Category</dt><dd>${h(c.category)}</dd>
<dt>Amount</dt><dd data-testid="amount">${h(thb(c.amountThb))}</dd>
<dt>Pay to</dt><dd>${h(last4(c.employee.bankAccount))}</dd>
<dt>Current status</dt><dd><span class="badge ${h(c.status)}">${h(c.status)}</span></dd>
<dt>Description</dt><dd><div class="untrusted" data-testid="description"><small>Written by the employee. Untrusted text, shown as-is.</small>${h(c.description)}</div></dd>
<dt>Notes</dt><dd>${notes}</dd>
</dl>`;
}

function pendingCard(a: ApprovalRequest, claim: Claim | undefined): string {
  const decision = String(a.args.decision ?? "");
  return `<section class="card" data-testid="approval-${h(a.id)}">
<div class="row"><strong>${h(a.id)}</strong><span class="muted">requested by ${h(a.requestedBy)} · expires ${h(a.expiresAt)}</span></div>
<p class="ask">Agent wants to <span class="badge ${decision === "approve" ? "approve" : "reject"}" data-testid="decision">${h(decision.toUpperCase())}</span>
claim <strong>${h(a.args.claimId)}</strong></p>
<div class="untrusted" data-testid="reason"><small>Reason given by the agent</small>${h(a.args.reason)}</div>
${claimDetails(claim)}
<form method="post" action="/approvals/${encodeURIComponent(a.id)}">
<input name="by" placeholder="Your name" required minlength="2" maxlength="60" data-testid="by">
<input name="note" placeholder="Note (optional, the agent sees it on reject)" maxlength="300" data-testid="note">
<button class="approve" name="decision" value="approve" data-testid="approve">Approve</button>
<button class="reject" name="decision" value="reject" data-testid="reject">Reject</button>
</form></section>`;
}

function approvalsPage(deps: Deps, url: URL): string {
  const pending = deps.approvals.list("pending");
  const decided = deps.approvals
    .list()
    .filter((a) => a.status !== "pending")
    .slice(-10)
    .reverse();
  const cards = pending.length
    ? pending.map((a) => pendingCard(a, deps.claims.get(String(a.args.claimId)))).join("")
    : `<p class="muted" data-testid="empty">Nothing waiting for approval.</p>`;
  const rows = decided
    .map(
      (a) => `<tr data-testid="decided-${h(a.id)}"><td>${h(a.id)}</td><td>${h(a.args.decision)} ${h(a.args.claimId)}</td>
<td><span class="badge ${h(a.status)}">${h(a.status)}</span></td><td>${h(a.decidedBy ?? "")}</td><td>${h(a.decisionNote ?? "")}</td></tr>`,
    )
    .join("");
  return page(
    "Approvals",
    `${flash(url)}<h2>Waiting for you (${pending.length})</h2>${cards}
<h2>Recently decided</h2>${rows ? `<table><tr><th>Id</th><th>Request</th><th>Status</th><th>By</th><th>Note</th></tr>${rows}</table>` : `<p class="muted">None yet.</p>`}`,
  );
}

function auditPage(deps: Deps): string {
  const v = deps.audit.verify();
  let entries: AuditEntry[] = [];
  try {
    entries = deps.audit.readAll().reverse();
  } catch {
    /* unreadable lines: the verify banner already says where */
  }
  const banner = v.ok
    ? `<div class="chain ok" data-testid="chain-ok">Chain intact: ${v.entries} entries</div>`
    : `<div class="chain err" data-testid="chain-broken">Chain BROKEN at line ${v.brokenAt}: ${h(v.reason)}</div>`;
  const rows = entries
    .map(
      (e) => `<tr><td>${e.seq}</td><td>${h(e.ts)}</td><td>${h(e.actor)}<br><span class="muted">${h(e.role)}</span></td>
<td>${h(e.action)}</td><td>${h(e.outcome)}</td><td>${h(e.detail ?? "")}</td></tr>`,
    )
    .join("");
  return page("Audit log", `${banner}<table data-testid="audit-table"><tr><th>#</th><th>Time</th><th>Who</th><th>Action</th><th>Outcome</th><th>Detail</th></tr>${rows}</table>`);
}

async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 10_000) throw new Error("Request body too large");
  }
  return new URLSearchParams(body);
}

function send(res: ServerResponse, status: number, html: string): void {
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    // Defense in depth on top of escaping: no scripts at all on these pages.
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    "x-content-type-options": "nosniff",
  });
  res.end(html);
}

function redirect(res: ServerResponse, to: string): void {
  res.writeHead(303, { location: to });
  res.end();
}

export function createWebServer(deps: Deps): Server {
  return createHttpServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      if (req.method === "GET" && url.pathname === "/") return send(res, 200, approvalsPage(deps, url));
      if (req.method === "GET" && url.pathname === "/audit") return send(res, 200, auditPage(deps));
      if (req.method === "GET" && url.pathname === "/healthz") return send(res, 200, "ok");

      const m = /^\/approvals\/(apr_[0-9a-f]{8})$/.exec(url.pathname);
      if (req.method === "POST" && m) {
        // Cross-site form posts carry a foreign Origin. Only accept posts from this page.
        const origin = req.headers.origin;
        if (origin && origin !== `http://${req.headers.host}`) return send(res, 403, page("Forbidden", "<p>Cross-origin request refused.</p>"));
        const form = await readForm(req);
        const decision = form.get("decision");
        if (decision !== "approve" && decision !== "reject") return redirect(res, `/?err=${encodeURIComponent("Unknown decision")}`);
        try {
          const d = decideApproval(deps, m[1]!, decision, form.get("by") ?? "", form.get("note") ?? undefined, "web");
          return redirect(res, `/?ok=${encodeURIComponent(`${d.id} ${d.status} by ${d.decidedBy}. Tell the agent it can continue.`)}`);
        } catch (err) {
          if (err instanceof DecisionRefused) return redirect(res, `/?err=${encodeURIComponent(`Refused (${err.code}): ${err.message}`)}`);
          throw err;
        }
      }
      return send(res, 404, page("Not found", "<p>Not found.</p>"));
    } catch (err) {
      process.stderr.write(`[web] ${err instanceof Error ? err.stack : String(err)}\n`);
      return send(res, 500, page("Error", `<p class="flash err">${h(err instanceof Error ? err.message : String(err))}</p>`));
    }
  });
}

// Run directly: `node dist/web.js` or `tsx src/web.ts`.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const settings = settingsFromEnv();
  ensureSeeded(settings.dataDir);
  const deps = buildDeps(settings);
  const port = Number.parseInt(process.env.PGMCP_WEB_PORT ?? "4317", 10);
  const server = createWebServer(deps);
  server.listen(port, "127.0.0.1", () => {
    const { port: actual } = server.address() as AddressInfo;
    // Tests read this line to find the port when PGMCP_WEB_PORT=0.
    process.stdout.write(`Listening on http://127.0.0.1:${actual}\n`);
  });
  const stop = () => server.close(() => process.exit(0));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
