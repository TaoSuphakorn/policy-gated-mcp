/**
 * Chat with Claude in the terminal while it works on expense claims through policy-gated-mcp.
 *
 *   export ANTHROPIC_API_KEY=sk-ant-...
 *   npm run agent
 *
 * When Claude asks for an approval, approve it in another terminal:
 *   npm run approvals -- approve <id> --by <your-name>
 * then type "approved" here.
 */
import Anthropic from "@anthropic-ai/sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createInterface } from "node:readline/promises";
import { join, resolve } from "node:path";
import { mcpToolsForClaude, runTurn, type ModelFn } from "./loop.js";

const root = resolve(import.meta.dirname, "..", "..");
const modelName = process.env.ANTHROPIC_MODEL ?? "claude-sonnet-5-5";

if (!process.env.ANTHROPIC_API_KEY) {
  console.error("Set ANTHROPIC_API_KEY first. The rest of the project (tests, demo) does not need it.");
  process.exit(1);
}

const anthropic = new Anthropic();
const model: ModelFn = async ({ system, messages, tools }) =>
  anthropic.messages.create({ model: modelName, max_tokens: 1024, system, messages, tools });

const mcp = new Client({ name: "example-agent", version: "0.1.0" });
await mcp.connect(
  new StdioClientTransport({
    command: process.execPath,
    args: [join(root, "dist", "index.js")],
    env: {
      ...(process.env as Record<string, string>),
      PGMCP_ROLE: process.env.PGMCP_ROLE ?? "finance_agent",
      PGMCP_ACTOR: process.env.PGMCP_ACTOR ?? "claude-agent",
    },
    stderr: "ignore",
  }),
);

const tools = await mcpToolsForClaude(mcp);
const messages: Anthropic.MessageParam[] = [];
const rl = createInterface({ input: process.stdin, output: process.stdout });

console.log(`Model ${modelName}. Tools: ${tools.map((t) => t.name).join(", ")}`);
console.log(`Try: "Which submitted claims are over 5,000 THB? Approve the training one." Empty line to quit.\n`);

try {
  for (;;) {
    const input = (await rl.question("you> ")).trim();
    if (!input) break;
    const turn = await runTurn({
      model,
      mcp,
      tools,
      messages,
      userText: input,
      onToolCall: (name, args) => console.log(`  \x1b[2m-> ${name} ${JSON.stringify(args)}\x1b[0m`),
    });
    console.log(`\nclaude> ${turn.finalText}\n`);
  }
} finally {
  rl.close();
  await mcp.close();
}
