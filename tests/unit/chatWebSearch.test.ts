import { describe, expect, it } from "vitest";
import { cleanSources, isExplicitSearch, validateSearchQuery } from "../../src/server/chat/webSearch.js";

describe("chat web boundary", () => {
  const snapshot = JSON.stringify({ people: [{ name: "Alice" }], tastes: [{ text: "secret cabin" }] });
  it("detects explicit requests", () => {
    expect(isExplicitSearch("procura na net horários do Oceanário")).toBe(true);
    expect(isExplicitSearch("What are my saved plans today?")).toBe(false);
  });
  it("rejects personal, health, address, phone, coordinate, known records and oversized queries", () => {
    for (const q of ["my allergy to peanuts", "alice@example.com", "Alice restaurant", "secret cabin", "38.7223, -9.1393", "Rua Augusta 12", "+351 912 345 678", "medical diagnosis", "a".repeat(121)]) {
      expect(validateSearchQuery(q, snapshot), q).toBe(false);
    }
    expect(validateSearchQuery("Oceanário opening hours", snapshot)).toBe(true);
    expect(validateSearchQuery("Oceanário hours", "invalid snapshot")).toBe(false);
  });
  it("retains only clean, unique HTTPS citations, at most four", () => {
    const sources = cleanSources([{ url: "http://bad.test/" }, { url: "https://example.com/a?token=secret#x", title: "A" }, { url: "https://example.com/a", title: "duplicate" }, ...[1, 2, 3, 4].map((n) => ({ url: `https://example${n}.com`, title: `Title ${n}` }))]);
    expect(sources).toHaveLength(4);
    expect(sources[0]).toEqual({ title: "A", url: "https://example.com/a" });
  });
});
