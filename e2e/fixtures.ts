import { test as base, expect } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const ROOT = resolve(import.meta.dirname, "..");
const DIST = join(ROOT, "dist");

export interface Agent {
  /** Calls an MCP tool on the real server process and returns the parsed JSON result. */
  call: (tool: string, args?: Record<string, unknown>) => Promise<{ isError: boolean; data: any }>;
}

export interface Env {
  dataDir: string;
  webUrl: string;
  agent: Agent;
  /** Reads a claim straight from the data file, to check state without going through either UI. */
  claim: (id: string) => any;
  editClaims: (fn: (claims: any[]) => void) => void;
}

function startWeb(dataDir: string): Promise<{ proc: ChildProcess; url: string }> {
  return new Promise((ok, fail) => {
    const proc = spawn(process.execPath, [join(DIST, "web.js")], {
      env: { ...process.env, PGMCP_DATA_DIR: dataDir, PGMCP_WEB_PORT: "0" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    const timer = setTimeout(() => fail(new Error(`web server did not start: ${out}`)), 10_000);
    proc.stdout!.on("data", (d) => {
      out += d;
      const m = /Listening on (http:\/\/\S+)/.exec(out);
      if (m) {
        clearTimeout(timer);
        ok({ proc, url: m[1]! });
      }
    });
    proc.stderr!.on("data", (d) => (out += d));
    proc.on("exit", (code) => fail(new Error(`web server exited with ${code}: ${out}`)));
  });
}

export const test = base.extend<{ env: Env }>({
  env: async ({}, use) => {
    const dataDir = mkdtempSync(join(tmpdir(), "pgmcp-e2e-"));
    const web = await startWeb(dataDir); // also seeds the demo claims

    const client = new Client({ name: "e2e-agent", version: "0.0.0" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [join(DIST, "index.js")],
        env: { ...(process.env as Record<string, string>), PGMCP_DATA_DIR: dataDir, PGMCP_ROLE: "finance_agent", PGMCP_ACTOR: "claude-agent" },
        stderr: "ignore",
      }),
    );

    const claimsPath = join(dataDir, "claims.json");
    const readClaims = () => JSON.parse(readFileSync(claimsPath, "utf8")) as any[];

    await use({
      dataDir,
      webUrl: web.url,
      agent: {
        call: async (tool, args = {}) => {
          const r = (await client.callTool({ name: tool, arguments: args })) as { isError?: boolean; content: { text: string }[] };
          return { isError: !!r.isError, data: JSON.parse(r.content[0]!.text) };
        },
      },
      claim: (id) => readClaims().find((c) => c.id === id),
      editClaims: (fn) => {
        const claims = readClaims();
        fn(claims);
        writeFileSync(claimsPath, JSON.stringify(claims, null, 2));
      },
    });

    await client.close();
    web.proc.kill();
    rmSync(dataDir, { recursive: true, force: true });
  },
});

export { expect };

export const evidence = (name: string) => join(ROOT, "docs", "evidence", name);
