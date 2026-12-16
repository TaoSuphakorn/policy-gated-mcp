import { describe, expect, it } from "vitest";
import { escapeHtml } from "../src/web.js";

describe("escapeHtml", () => {
  it("escapes every character that can open a tag or break out of an attribute", () => {
    expect(escapeHtml(`<img src=x onerror="a('b')">&`)).toBe("&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;");
  });

  it("handles non-strings and missing values", () => {
    expect(escapeHtml(undefined)).toBe("");
    expect(escapeHtml(12500)).toBe("12500");
  });
});
