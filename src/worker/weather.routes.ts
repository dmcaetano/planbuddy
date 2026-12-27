import { Hono } from "hono";
import { geocodeCity, reverseGeocode } from "../server/weather/openMeteo.js";
import { requireAuth } from "./middleware.js";

export const weatherRouter = new Hono();
weatherRouter.use("*", requireAuth);

weatherRouter.get("/geocode", async (c) => {
  const q = (c.req.query("q") ?? "").trim();
  if (q.length < 2) {
    return c.json({ results: [] });
  }
  const results = await geocodeCity(q);
  return c.json({ results });
});

weatherRouter.get("/reverse", async (c) => {
  const lat = Number(c.req.query("lat"));
  const lng = Number(c.req.query("lng"));
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return c.json({ error: "Invalid coordinates" }, 400);
  }
  return c.json({ result: await reverseGeocode(lat, lng) });
});
