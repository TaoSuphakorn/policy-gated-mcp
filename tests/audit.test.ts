import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { AuditLog, canonicalJson } from "../src/audit.js";
import { FakeClock, tempDataDir } from "./helpers.js";

function logWith(n: number) {
  const path = join(tempDataDir(), "audit.jsonl");
  const log = new AuditLog(path, new FakeClock().now);
  for (let i = 0; i < n; i++) log.append({ actor: "a", role: "r", action: `t${i}`, outcome: "allowed", args: { i } });
  return { path, log };
}

const lines = (p: string) => readFileSync(p, "utf8").split("\n").filter(Boolean);

describe("canonicalJson", () => {
  it("is independent of key order", () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe(canonicalJson({ a: { c: 3, d: 2 }, b: 1 }));
  });
});

describe("AuditLog", () => {
  it("verifies an untouched chain", () => {
    const { log } = logWith(5);
    expect(log.verify()).toEqual({ ok: true, entries: 5 });
  });

  it("verifies an empty log", () => {
    expect(new AuditLog(join(tempDataDir(), "none.jsonl"), new FakeClock().now).verify()).toEqual({ ok: true, entries: 0 });
  });

  it("detects an edited entry", () => {
    const { path, log } = logWith(5);
    const l = lines(path);
    l[2] = l[2]!.replace('"outcome":"allowed"', '"outcome":"denied"');
    writeFileSync(path, l.join("\n") + "\n");
    expect(log.verify()).toMatchObject({ ok: false, brokenAt: 3, reason: expect.stringMatching(/hash/) });
  });

  it("detects a deleted entry", () => {
    const { path, log } = logWith(5);
    const l = lines(path);
    l.splice(1, 1);
    writeFileSync(path, l.join("\n") + "\n");
    expect(log.verify()).toMatchObject({ ok: false, brokenAt: 2 });
  });

  it("detects a line that is not JSON", () => {
    const { path, log } = logWith(2);
    writeFileSync(path, readFileSync(path, "utf8") + "garbage\n");
    expect(log.verify()).toMatchObject({ ok: false, brokenAt: 3, reason: "line is not valid JSON" });
  });
});
