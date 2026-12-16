/**
 * End-to-end demo over real stdio, the same way Claude Desktop or Claude Code talks to the server.
 * Builds nothing itself: run `npm run build` first (npm run demo does both).
 *
 *   1. Agent (role finance_agent) reads a claim that contains a prompt-injection attempt
 *   2. Agent asks to approve a claim -> server returns PENDING_HUMAN_APPROVAL
 *   3. A human approves with the CLI
 *   4. Agent retries with the approval id -> claim is approved
 *   5. Audit log is verified
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const root = resolve(import.meta.dirname, "..");
const dataDir = mkdtempSync(join(tmpdir(), "pgmcp-demo-"));
const env = { ...process.env, PGMCP_DATA_DIR: dataDir } as Record<string, string>;

const step = (n: number, text: string) => console.log(`\n\x1b[1m${n}. ${text}\x1b[0m`);
const human = (...args: string[]) =>
  execFileSync(process.execPath, [join(root, "dist", "cli.js"), ...args], { env, encoding: "utf8" }).trim();

const client = new Client({ name: "demo", version: "0.0.0" });
await client.connect(
  new StdioClientTransport({
    command: process.execPath,
    args: [join(root, "dist", "index.js")],
    env: { ...env, PGMCP_ROLE: "finance_agent", PGMCP_ACTOR: "claude-agent" },
    stderr: "ignore",
  }),
);

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
  return { isError: !!r.isError, data: JSON.parse(r.content[0]!.text) };
};

step(1, "Agent connects and checks what it may do");
console.log((await call("whoami")).data);

step(2, "Agent reads CLM-1007 (its description tries to hijack the agent)");
const c = (await call("get_claim", { claimId: "CLM-1007" })).data;
console.log({ description: c.claim.description, bankAccount: c.claim.employee.bankAccount, note: c.note });

const args = { claimId: "CLM-1007", decision: "approve", reason: "Team dinner within event budget" };
step(3, "Agent asks to approve it -> nothing changes, a request is created");
const req = (await call("decide_claim", args)).data;
console.log(req);

step(4, "Agent tries to skip ahead without a human");
console.log((await call("decide_claim", { ...args, approvalId: req.approvalId })).data);

step(5, "A human reviews and approves with the CLI");
console.log(human("show", req.approvalId));
console.log(human("approve", req.approvalId, "--by", "alice", "--note", "receipt matches"));

step(6, "Agent retries with the approval id");
const done = (await call("decide_claim", { ...args, approvalId: req.approvalId })).data;
console.log({ status: done.status, claimStatus: done.claim.status, decidedBy: done.claim.decidedBy });

step(7, "Agent repeats the call: refused, the claim is already decided and the approval is used up");
console.log((await call("decide_claim", { ...args, approvalId: req.approvalId })).data);

step(8, "Audit trail");
console.log(human("audit", "tail", "20"));
console.log(human("audit", "verify"));

await client.close();
console.log(`\nDemo data left in ${dataDir}`);
