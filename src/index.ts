#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { buildDeps, ensureSeeded, settingsFromEnv } from "./config.js";
import { createServer } from "./server.js";

// stdout carries the MCP protocol, so all logging goes to stderr.
const log = (msg: string) => process.stderr.write(`[policy-gated-mcp] ${msg}\n`);

async function main(): Promise<void> {
  const settings = settingsFromEnv();
  const deps = buildDeps(settings);

  if (!deps.policy.hasRole(settings.role)) {
    log(`Unknown role "${settings.role}". Set PGMCP_ROLE to one of the roles in ${settings.policyPath}.`);
    process.exit(2);
  }
  if (ensureSeeded(settings.dataDir)) log(`Seeded demo data into ${settings.dataDir}`);

  const integrity = deps.audit.verify();
  if (!integrity.ok) {
    // Refuse to run on a log we cannot trust; the operator must investigate first (see docs/RUNBOOK.md).
    log(`Audit log failed verification at line ${integrity.brokenAt}: ${integrity.reason}. Refusing to start.`);
    process.exit(3);
  }

  const server = createServer(deps);
  await server.connect(new StdioServerTransport());
  log(`Ready. actor=${settings.actor} role=${settings.role} tools=${deps.policy.toolsFor(settings.role).join(",")}`);

  const shutdown = async () => {
    await server.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  log(`Fatal: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
