import { describe, expect, it } from "vitest";
import { overpassQuery, parseOverpassElements, readLisbonBootstrap } from "../../src/server/resolver/placeResolver.js";

describe("place resolver catalogue", () => {
  it("ships a large Lisbon bootstrap catalogue for instant cold starts", async () => {
    const venues = await readLisbonBootstrap(38.7223, -9.1393);
    expect(venues.length).toBeGreaterThan(10_000);
    expect(venues.filter((venue) => venue.category === "food").length).toBeGreaterThan(1_000);
    expect(await readLisbonBootstrap(41.15, -8.61)).toEqual([]);
  });

  it("caps external discovery at 60 km", () => {
    const query = overpassQuery(38.7223, -9.1393, 500);
    expect(query).toContain("around:60000");
    expect(query).toContain('"amenity"~"restaurant|cafe|biergarten|food_court"');
  });

  it("parses nodes and centered ways into typed, source-backed venues", () => {
    const venues = parseOverpassElements([
      {
        type: "node",
        id: 1,
        lat: 38.72,
        lon: -9.14,
        tags: { name: "Peixe Bom", amenity: "restaurant", cuisine: "seafood;portuguese", dog: "yes" },
      },
      {
        type: "way",
        id: 2,
        center: { lat: 38.73, lon: -9.15 },
        tags: { name: "Jardim Real", leisure: "garden", "addr:city": "Lisboa" },
      },
    ]);
    expect(venues).toHaveLength(2);
    expect(venues[0]).toMatchObject({ category: "food", subcategory: "restaurant" });
    expect(venues[0].tags).toEqual(expect.arrayContaining(["seafood", "portuguese", "dog friendly"]));
    expect(venues[0].sourceUrl).toBe("https://www.openstreetmap.org/node/1");
    expect(venues[1]).toMatchObject({ category: "outdoor", subcategory: "garden", address: "Lisboa" });
  });

  it("deduplicates the same nearby named feature and drops unsupported records", () => {
    const venues = parseOverpassElements([
      { type: "node", id: 1, lat: 38.72, lon: -9.14, tags: { name: "Jardim da Luz", leisure: "park" } },
      { type: "way", id: 2, center: { lat: 38.7201, lon: -9.1401 }, tags: { name: "Jardim da Luz", leisure: "park" } },
      { type: "node", id: 3, lat: 38.72, lon: -9.14, tags: { name: "Unrelated Shop", shop: "clothes" } },
      { type: "node", id: 4, tags: { name: "Missing Coordinates", tourism: "museum" } },
    ]);
    expect(venues.map((venue) => venue.name)).toEqual(["Jardim da Luz"]);
  });
});

describe("public place discovery", () => {
  it("uses OpenRouter search and returns only cited matches from the verified catalogue", async () => {
    const { env } = await import("../../src/server/env.js");
    const { searchPlacesLive } = await import("../../src/server/resolver/placeResolver.js");
    const { vi } = await import("vitest");
    const key = env.OPENROUTER_API_KEY;
    const oldFetch = global.fetch;
    env.OPENROUTER_API_KEY = "test-key";
    const venues = parseOverpassElements([{ type: "node", id: 1, lat: 38.72, lon: -9.14, tags: { name: "Real Place", amenity: "restaurant" } }]);
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ choices: [{ message: {
      content: JSON.stringify({ places: [{ name: "Real Place", sourceUrl: "https://example.org/real" }, { name: "Invented Place", sourceUrl: "https://example.org/real" }] }),
      annotations: [{ type: "url_citation", url_citation: { url: "https://example.org/real", title: "Source" } }],
    } }] }), { status: 200 }));
    global.fetch = fetchMock as typeof fetch;
    try {
      expect(await searchPlacesLive({ lat: 38.721234, lng: -9.141234, radiusKm: 3, kind: "restaurant", query: "private household health preference" }, venues)).toEqual(venues);
      const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
      expect(JSON.stringify(body)).not.toContain("38.721234");
      expect(JSON.stringify(body)).not.toContain("private household health preference");
      expect(body.model).toBe("deepseek/deepseek-v4-flash");
      expect(body.reasoning).toEqual({ enabled: false });
      expect(body.plugins).toEqual([{ id: "web", engine: "parallel", max_results: 4 }]);
    } finally { env.OPENROUTER_API_KEY = key; global.fetch = oldFetch; }
  });

  it("reports missing credentials instead of inventing places", async () => {
    const { env } = await import("../../src/server/env.js");
    const { searchPlacesLive } = await import("../../src/server/resolver/placeResolver.js");
    const key = env.OPENROUTER_API_KEY;
    env.OPENROUTER_API_KEY = undefined;
    try { await expect(searchPlacesLive({ lat: 0, lng: 0, radiusKm: 1, kind: "restaurant" }, [])).rejects.toThrow(/OPENROUTER_API_KEY/); }
    finally { env.OPENROUTER_API_KEY = key; }
  });
  it("reports provider failure and missing citations", async () => {
    const { env } = await import("../../src/server/env.js");
    const { searchPlacesLive } = await import("../../src/server/resolver/placeResolver.js");
    const key = env.OPENROUTER_API_KEY, oldFetch = global.fetch;
    env.OPENROUTER_API_KEY = "test-key";
    const search = { lat: 0, lng: 0, radiusKm: 1, kind: "restaurant" as const };
    try {
      global.fetch = (async () => new Response("unavailable", { status: 503 })) as typeof fetch;
      await expect(searchPlacesLive(search, [])).rejects.toThrow(/503/);
      global.fetch = (async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ places: [{ name: "Place", sourceUrl: "https://example.org" }] }) } }] }), { status: 200 })) as typeof fetch;
      await expect(searchPlacesLive(search, [])).rejects.toThrow(/no citations/);
    } finally { env.OPENROUTER_API_KEY = key; global.fetch = oldFetch; }
  });

});
