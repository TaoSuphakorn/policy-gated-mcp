import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildDeps, ensureSeeded, PROJECT_ROOT } from "../src/config.js";
import { createServer, type ServerDeps } from "../src/server.js";

/** A clock tests can move forward, so expiry is tested without sleeping. */
export class FakeClock {
  constructor(private t = Date.parse("2026-12-10T09:00:00Z")) {}
  now = () => new Date(this.t);
  advanceMinutes(m: number) {
    this.t += m * 60_000;
  }
}

export interface Harness {
  dataDir: string;
  clock: FakeClock;
  deps: ServerDeps;
  client: Client;
  call: (name: string, args?: Record<string, unknown>) => Promise<{ isError: boolean; data: any }>;
  close: () => Promise<void>;
}

export function tempDataDir(): string {
  return mkdtempSync(join(tmpdir(), "pgmcp-test-"));
}

/** Starts a real MCP server and client connected in memory: the same protocol path an agent uses. */
export async function startHarness(role: string, opts: { actor?: string; dataDir?: string; clock?: FakeClock } = {}): Promise<Harness> {
  const dataDir = opts.dataDir ?? tempDataDir();
  const clock = opts.clock ?? new FakeClock();
  ensureSeeded(dataDir);
  const deps = buildDeps(
    { dataDir, policyPath: join(PROJECT_ROOT, "config", "policy.json"), actor: opts.actor ?? "test-agent", role },
    clock.now,
  );
  const server = createServer(deps);
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "0.0.0" });
  await Promise.all([server.connect(serverT), client.connect(clientT)]);

  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const res = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text: string }[] };
    const text = res.content[0]?.text ?? "";
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    return { isError: res.isError === true, data };
  };

  return {
    dataDir,
    clock,
    deps,
    client,
    call,
    close: async () => {
      await client.close();
      await server.close();
      if (!opts.dataDir) rmSync(dataDir, { recursive: true, force: true });
    },
  };
}
