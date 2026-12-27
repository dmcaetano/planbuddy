import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { routeAgentVenueViews } from "../../src/server/plans/engine/routeAgent.js";
import { searchRestaurants, stopsNearVenue, createCatalogIndex } from "../../src/server/plans/engine/catalogPlanner.js";
import type { GenerateContext } from "../../src/server/ai/demoAi.js";
import type { ResolvedVenue } from "../../src/server/resolver/placeResolver.js";

const catalog: ResolvedVenue[] = JSON.parse(readFileSync(new URL("../../src/server/resolver/data/lisbon-catalog.json", import.meta.url), "utf8"));
const ctx: GenerateContext = { scale: "weekend", homeBaseLabel: "Lisbon", homeBaseLat: 38.7223, homeBaseLng: -9.1393, participants: [], moodContext: "seafood and a walk", radiusKm: 20, activeConstraints: [], loveTastes: [], recentSuggestions: [], seed: "parity" };

describe("route agent venue views", () => {
  it("preserves exact search results on the real catalogue for varied contexts and queries", () => {
    const views = routeAgentVenueViews(catalog);
    for (const context of [ctx, { ...ctx, moodContext: "Setting: indoors Walking: 20-40 minutes", radiusKm: 2 }, { ...ctx, homeBaseLat: null }]) {
      const index = createCatalogIndex(context, catalog);
      for (const query of [undefined, "", "seafood", "sushi", "Jardím", "no such venue", "a b"]) {
        for (const options of [{ query }, { query, limit: 3, offset: 2, maxHomeKm: 5 }]) {
          expect(index.search(options)).toEqual(searchRestaurants(context, catalog, options));
        }
      }
      const ids = [...catalog.filter(v => v.category === "food").slice(0, 8), ...catalog.filter(v => v.category !== "food").slice(0, 3)].map(v => v.id).concat("missing");
      for (const id of ids) for (const query of [undefined, "garden", "Jardím"]) {
        expect(index.stopsNear(id, { query })).toEqual(stopsNearVenue(context, catalog, id, { query }));
      }
    }
  });
  it("retains first duplicate id and observes live additions", () => {
    const food = catalog.find(v => v.category === "food")!;
    const stop = catalog.find(v => v.category !== "food")!;
    const venues = [{ ...food, id: "duplicate" }, { ...stop, id: "duplicate" }];
    const views = routeAgentVenueViews(venues);
    const index = createCatalogIndex(ctx, venues);
    expect(stopsNearVenue(ctx, views.stops("duplicate"), "duplicate")).toEqual(stopsNearVenue(ctx, venues, "duplicate"));
    venues.push({ ...stop, id: "added" }, { ...food, id: "added-food" });
    expect(index.search()).toEqual(searchRestaurants(ctx, venues));
    expect(index.stopsNear("added-food")).toEqual(stopsNearVenue(ctx, venues, "added-food"));
  });
  it("preserves nearby results at the antimeridian and poles", () => {
    const meal = catalog.find(v => v.category === "food" && v.subcategory === "restaurant")!;
    const stop = catalog.find(v => v.category === "outdoor")!;
    for (const [lat, lng, stopLat, stopLng] of [[0, 179.999, 0, -179.999], [89.999, 20, 89.999, -160], [-89.999, -179.99, -89.999, 0]]) {
      const venues = [{ ...meal, lat, lng }, { ...stop, id: "polar-stop", lat: stopLat, lng: stopLng }];
      const context = { ...ctx, homeBaseLat: lat, homeBaseLng: lng };
      expect(createCatalogIndex(context, venues).stopsNear(meal.id)).toEqual(stopsNearVenue(context, venues, meal.id));
    }
  });

});
