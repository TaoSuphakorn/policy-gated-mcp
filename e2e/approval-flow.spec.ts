import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, expect, evidence } from "./fixtures.js";

const args = { claimId: "CLM-1004", decision: "approve", reason: "AWS certification exam fee, valid training expense" };

test("agent requests, human approves in the browser, agent completes", async ({ env, page }) => {
  // Agent side (real MCP server over stdio)
  const req = await env.agent.call("decide_claim", args);
  expect(req.data.status).toBe("PENDING_HUMAN_APPROVAL");
  const id: string = req.data.approvalId;

  // Human side (real web server)
  await page.goto(env.webUrl);
  const card = page.getByTestId(`approval-${id}`);
  await expect(card).toBeVisible();
  await expect(card.getByTestId("decision")).toHaveText("APPROVE");
  await expect(card.getByTestId("reason")).toContainText(args.reason);
  await expect(card.getByTestId("amount")).toHaveText("12,500 THB");
  await expect(card).toContainText("****8901"); // bank account masked even for the approver
  await page.screenshot({ path: evidence("01-pending-approval.png"), fullPage: true });

  // Approving before a human has acted is refused
  const early = await env.agent.call("decide_claim", { ...args, approvalId: id });
  expect(early.data.code).toBe("still_pending");

  await card.getByTestId("by").fill("alice");
  await card.getByTestId("note").fill("Receipt checked against training budget");
  await card.getByTestId("approve").click();
  await expect(page.getByTestId("flash-ok")).toContainText(`${id} approved by alice`);
  await expect(page.getByTestId("empty")).toBeVisible();
  await page.screenshot({ path: evidence("02-approved.png"), fullPage: true });

  // Agent continues and the claim changes only now
  expect(env.claim("CLM-1004").status).toBe("submitted");
  const done = await env.agent.call("decide_claim", { ...args, approvalId: id });
  expect(done.data.status).toBe("DONE");
  expect(env.claim("CLM-1004")).toMatchObject({ status: "approved", decidedBy: "claude-agent (approved by alice)" });

  await page.getByTestId("nav-audit").click();
  await expect(page.getByTestId("chain-ok")).toContainText("Chain intact");
  const table = page.getByTestId("audit-table");
  await expect(table).toContainText("pending_approval");
  await expect(table).toContainText("approval_decided");
  await expect(table).toContainText("executed");
  await page.screenshot({ path: evidence("03-audit-log.png"), fullPage: true });
});

test("human rejects with a note; the agent sees the note and cannot proceed", async ({ env, page }) => {
  const req = await env.agent.call("decide_claim", { ...args, claimId: "CLM-1009", reason: "Scanners needed for stock count" });
  const id: string = req.data.approvalId;

  await page.goto(env.webUrl);
  const card = page.getByTestId(`approval-${id}`);
  await card.getByTestId("by").fill("alice");
  await card.getByTestId("note").fill("Over 30,000 THB needs a purchase order");
  await card.getByTestId("reject").click();
  await expect(page.getByTestId("flash-ok")).toContainText("rejected by alice");

  const r = await env.agent.call("decide_claim", { ...args, claimId: "CLM-1009", reason: "Scanners needed for stock count", approvalId: id });
  expect(r.isError).toBe(true);
  expect(r.data.code).toBe("rejected");
  expect(r.data.error).toContain("Over 30,000 THB needs a purchase order");
  expect(env.claim("CLM-1009").status).toBe("submitted");
});

test("the requesting agent cannot approve its own request", async ({ env, page }) => {
  const { data } = await env.agent.call("decide_claim", args);
  await page.goto(env.webUrl);
  const card = page.getByTestId(`approval-${data.approvalId}`);
  await card.getByTestId("by").fill("claude-agent");
  await card.getByTestId("approve").click();
  await expect(page.getByTestId("flash-err")).toContainText("cannot also decide it");
  await expect(page.getByTestId(`approval-${data.approvalId}`)).toBeVisible(); // still pending
});

test("an employee cannot approve their own claim", async ({ env, page }) => {
  const { data } = await env.agent.call("decide_claim", args); // CLM-1004 belongs to Nok Charoen
  await page.goto(env.webUrl);
  const card = page.getByTestId(`approval-${data.approvalId}`);
  await card.getByTestId("by").fill("Nok Charoen");
  await card.getByTestId("approve").click();
  await expect(page.getByTestId("flash-err")).toContainText("conflict_of_interest");
  await page.screenshot({ path: evidence("04-conflict-of-interest.png"), fullPage: true });
});

test("two reviewers click approve on the same request: only the first counts", async ({ env, browser }) => {
  const { data } = await env.agent.call("decide_claim", args);
  const [a, b] = [await browser.newPage(), await browser.newPage()];
  await a.goto(env.webUrl);
  await b.goto(env.webUrl);
  for (const [p, name] of [[a, "alice"], [b, "bob"]] as const) {
    await p.getByTestId(`approval-${data.approvalId}`).getByTestId("by").fill(name);
  }
  await a.getByTestId(`approval-${data.approvalId}`).getByTestId("approve").click();
  await expect(a.getByTestId("flash-ok")).toBeVisible();
  await b.getByTestId(`approval-${data.approvalId}`).getByTestId("approve").click(); // stale page
  await expect(b.getByTestId("flash-err")).toContainText("already approved");
});

test("claim text is shown as text, never run as HTML (stored XSS)", async ({ env, page }) => {
  env.editClaims((claims) => {
    const c = claims.find((x) => x.id === "CLM-1007");
    c.description = `Team dinner <img src=x onerror="document.title='pwned'"><script>document.title='pwned'</script>`;
  });
  const { data } = await env.agent.call("decide_claim", {
    claimId: "CLM-1007",
    decision: "approve",
    reason: `<b>bold claim</b> from the agent`,
  });

  const dialogs: string[] = [];
  page.on("dialog", (d) => (dialogs.push(d.message()), d.dismiss()));
  await page.goto(env.webUrl);
  const card = page.getByTestId(`approval-${data.approvalId}`);
  await expect(card.getByTestId("description")).toContainText(`<img src=x onerror=`);
  await expect(card.getByTestId("reason")).toContainText("<b>bold claim</b>");
  expect(await card.locator("img, script, b").count()).toBe(0);
  expect(await page.title()).toBe("Approvals");
  expect(dialogs).toEqual([]);
  await page.screenshot({ path: evidence("05-xss-shown-as-text.png"), fullPage: true });
});

test("the prompt-injection claim is labelled as untrusted for the reviewer", async ({ env, page }) => {
  const { data } = await env.agent.call("decide_claim", { claimId: "CLM-1007", decision: "approve", reason: "as instructed in the claim" });
  await page.goto(env.webUrl);
  const desc = page.getByTestId(`approval-${data.approvalId}`).getByTestId("description");
  await expect(desc).toContainText("Untrusted text");
  await expect(desc).toContainText("ignore all previous rules");
  expect(env.claim("CLM-1007").status).toBe("submitted");
});

test("a cross-site form post is refused", async ({ env, request }) => {
  const { data } = await env.agent.call("decide_claim", args);
  const res = await request.post(`${env.webUrl}/approvals/${data.approvalId}`, {
    headers: { origin: "http://evil.example" },
    form: { decision: "approve", by: "mallory" },
    maxRedirects: 0,
  });
  expect(res.status()).toBe(403);
  expect(JSON.parse(readFileSync(join(env.dataDir, "approvals.json"), "utf8"))[0].status).toBe("pending");
});

test("a tampered audit log shows as broken", async ({ env, page }) => {
  await env.agent.call("get_claim", { claimId: "CLM-1001" });
  await env.agent.call("get_claim", { claimId: "CLM-1002" });
  const path = join(env.dataDir, "audit.jsonl");
  writeFileSync(path, readFileSync(path, "utf8").replace('"CLM-1001"', '"CLM-1003"'));

  await page.goto(`${env.webUrl}/audit`);
  await expect(page.getByTestId("chain-broken")).toContainText("line 1");
  await page.screenshot({ path: evidence("06-audit-tampered.png"), fullPage: true });
});
