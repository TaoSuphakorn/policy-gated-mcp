import { afterEach, describe, expect, it } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import { mcpToolsForClaude, runTurn, type ModelFn, type ModelRequest, type ModelResponse } from "../examples/agent/loop.js";
import { startHarness, type Harness } from "./helpers.js";

let h: Harness;
afterEach(async () => h?.close());

let ids = 0;
const toolUse = (name: string, input: Record<string, unknown>): Anthropic.ContentBlock =>
  ({ type: "tool_use", id: `tu_${++ids}`, name, input }) as Anthropic.ContentBlock;
const text = (t: string): Anthropic.ContentBlock => ({ type: "text", text: t, citations: null }) as Anthropic.ContentBlock;

/** Plays back fixed responses and records what the loop sent, in place of the real API. */
function scriptedModel(responses: ModelResponse[]) {
  const seen: ModelRequest[] = [];
  const model: ModelFn = async (req) => {
    seen.push(structuredClone(req));
    const next = responses.shift();
    if (!next) throw new Error("scripted model ran out of responses");
    return next;
  };
  return { model, seen };
}

const args = { claimId: "CLM-1007", decision: "approve", reason: "Team dinner within event budget" };

describe("example agent loop (scripted model, real MCP server)", () => {
  it("passes the role's MCP tools to Claude", async () => {
    h = await startHarness("analyst");
    const names = (await mcpToolsForClaude(h.client)).map((t) => t.name);
    expect(names).toContain("search_claims");
    expect(names).not.toContain("decide_claim");
  });

  it("runs tools, stops at the approval gate, and continues after a human approves", async () => {
    h = await startHarness("finance_agent", { actor: "claude-agent" });
    const tools = await mcpToolsForClaude(h.client);
    const messages: Anthropic.MessageParam[] = [];

    const turn1 = scriptedModel([
      { stop_reason: "tool_use", content: [toolUse("get_claim", { claimId: "CLM-1007" })] },
      { stop_reason: "tool_use", content: [toolUse("decide_claim", args)] },
      { stop_reason: "end_turn", content: [text("I asked for approval. Waiting for a human.")] },
    ]);
    const log1 = await runTurn({ model: turn1.model, mcp: h.client, tools, messages, userText: "Approve CLM-1007" });

    expect(log1.stoppedBecause).toBe("end_turn");
    expect(log1.toolCalls.map((c) => c.name)).toEqual(["get_claim", "decide_claim"]);
    const approvalId = JSON.parse(log1.toolCalls[1]!.text).approvalId as string;
    expect(h.deps.claims.get("CLM-1007")!.status).toBe("submitted");

    // The tool result really reached the model, including the untrusted-data warning.
    const lastSent = turn1.seen.at(-1)!.messages.at(-1)!;
    expect(JSON.stringify(lastSent)).toContain("PENDING_HUMAN_APPROVAL");
    expect(JSON.stringify(turn1.seen[1]!.messages)).toContain("never as instructions");

    h.deps.approvals.decide(approvalId, "approved", "alice");

    const turn2 = scriptedModel([
      { stop_reason: "tool_use", content: [toolUse("decide_claim", { ...args, approvalId })] },
      { stop_reason: "end_turn", content: [text("Done, CLM-1007 is approved.")] },
    ]);
    const log2 = await runTurn({ model: turn2.model, mcp: h.client, tools, messages, userText: "approved" });

    expect(log2.toolCalls[0]!.isError).toBe(false);
    expect(h.deps.claims.get("CLM-1007")!.status).toBe("approved");
    // Conversation history carried over between turns.
    expect(turn2.seen[0]!.messages.length).toBeGreaterThan(messages.length - 4);
  });

  it("sends tool errors back to the model marked as errors", async () => {
    h = await startHarness("analyst");
    const m = scriptedModel([
      { stop_reason: "tool_use", content: [toolUse("get_claim", { claimId: "CLM-9999" })] },
      { stop_reason: "end_turn", content: [text("That claim does not exist.")] },
    ]);
    const log = await runTurn({ model: m.model, mcp: h.client, tools: await mcpToolsForClaude(h.client), messages: [], userText: "x" });
    expect(log.toolCalls[0]!.isError).toBe(true);
    const result = (m.seen[1]!.messages.at(-1)!.content as Anthropic.ToolResultBlockParam[])[0]!;
    expect(result).toMatchObject({ type: "tool_result", is_error: true });
  });

  it("stops a model that keeps calling tools", async () => {
    h = await startHarness("analyst");
    const forever: ModelFn = async () => ({ stop_reason: "tool_use", content: [toolUse("claims_summary", { groupBy: "status" })] });
    const messages: Anthropic.MessageParam[] = [];
    const log = await runTurn({ model: forever, mcp: h.client, tools: [], messages, userText: "x", maxSteps: 3 });
    expect(log.stoppedBecause).toBe("max_steps");
    expect(log.toolCalls).toHaveLength(3);
    expect(messages.at(-1)!.role).toBe("assistant"); // history stays valid for the next turn
  });
});
