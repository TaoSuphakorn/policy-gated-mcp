/**
 * Calls one MCP tool over real stdio and prints the result. Handy for debugging and for
 * driving the server from environments that can run commands but not MCP.
 *
 *   npx tsx scripts/call-tool.ts list_claims '{"status":"submitted"}'
 *   npx tsx scripts/call-tool.ts --list          # show the tools this role can see
 *
 * Role and actor come from PGMCP_ROLE / PGMCP_ACTOR, same as the server.
 */
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const root = resolve(import.meta.dirname, "..");
const [tool, rawArgs = "{}"] = process.argv.slice(2);
if (!tool) {
  console.error("Usage: call-tool.ts <tool> [json-args] | --list");
  process.exit(1);
}

let args: Record<string, unknown>;
try {
  args = JSON.parse(rawArgs);
} catch {
  console.error(`Arguments must be JSON, got: ${rawArgs}`);
  process.exit(1);
}

const client = new Client({ name: "call-tool", version: "0.1.0" });
await client.connect(
  new StdioClientTransport({
    command: process.execPath,
    args: [join(root, "dist", "index.js")],
    env: process.env as Record<string, string>,
    stderr: "ignore",
  }),
);

try {
  if (tool === "--list") {
    for (const t of (await client.listTools()).tools) console.log(`${t.name}: ${t.description}`);
  } else {
    const r = (await client.callTool({ name: tool, arguments: args })) as { isError?: boolean; content: { text?: string }[] };
    if (r.isError) console.log("TOOL ERROR:");
    console.log(r.content.map((c) => c.text ?? "").join("\n"));
    process.exitCode = r.isError ? 2 : 0;
  }
} finally {
  await client.close();
}
