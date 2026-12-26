import { afterEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ env: { OPENROUTER_API_KEY: "test-key", WEB_SEARCH_ENABLED: true } }));
vi.mock("../../src/server/db/client.js", () => ({ getDb: async () => ({ query: async () => ({ rows: [{ count: 1 }] }) }) }));
vi.mock("../../src/server/env.js", () => ({ env: mocks.env }));
import { cleanSources, isExplicitSearch, sanitizeSearchQuery, searchWeb, SEARCH_TIMEOUT_MS } from "../../src/server/chat/webSearch.js";
import { typedByUser } from "../../src/server/chat/service.js";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const snapshot = JSON.stringify({
  people: [{ name: "Alice Ferreira" }, { name: "Rex" }],
  circle: [{ name: "Bruno Costa" }],
  constraints: [{ text: "peanut allergy" }, { text: "insulina de manhã", note: "toma metformina" }],
  tastes: [{ text: "trilhos" }, { text: "peixe" }],
});
const clean = (q: string, typed = q) => sanitizeSearchQuery(q, snapshot, typed);

describe("web query sanitising removes private parts instead of refusing", () => {
  it("detects explicit requests", () => {
    expect(isExplicitSearch("procura na net horários do Oceanário")).toBe(true);
    expect(isExplicitSearch("What are my saved plans today?")).toBe(false);
  });
  it("keeps digits, dates, years, tastes, cities and places", () => {
    expect(clean("concerto 27 dezembro Lisboa")).toBe("concerto 27 dezembro Lisboa");
    expect(clean("museu 25 de Abril horário")).toBe("museu 25 de Abril horário");
    expect(clean("festivais de verão 2027")).toBe("festivais de verão 2027");
    expect(clean("melhores trilhos perto de Sintra", "quero trilhos")).toBe("melhores trilhos perto de Sintra");
    expect(clean("restaurantes de peixe em Cascais")).toBe("restaurantes de peixe em Cascais");
  });
  it("removes emails, urls, phones, postcodes, addresses and coordinates", () => {
    expect(clean("Oceanário horário alice@example.com")).toBe("Oceanário horário");
    expect(clean("Oceanário horário https://x.test/a?b=1")).toBe("Oceanário horário");
    expect(clean("Oceanário bilhetes +351 912 345 678")).toBe("Oceanário bilhetes");
    expect(clean("café perto de 1100-148 Lisboa")).toBe("café perto de Lisboa");
    expect(clean("pizzaria Rua Augusta 12 Lisboa")).toBe("pizzaria Lisboa");
    expect(clean("pizzeria 221B Baker Street London")).toBe("pizzeria London");
    expect(clean("tempo 38.7223, -9.1393 amanhã")).toBe("tempo amanhã");
  });
  it("removes names and private constraint text unless the user typed them now (accent-folded)", () => {
    expect(clean("restaurante para a Alice Ferreira em Lisboa", "restaurante em Lisboa")).toBe("restaurante para a em Lisboa");
    expect(clean("jantar com BRUNO Lisboa", "jantar Lisboa")).toBe("jantar com Lisboa");
    expect(clean("restaurante sem peanut allergy Lisboa", "restaurante Lisboa")).toBe("restaurante sem Lisboa");
    expect(clean("farmácia insulina de manha Lisboa", "farmácia Lisboa")).toBe("farmácia Lisboa");
    expect(clean("alergia a amendoim restaurante", "restaurante")).toBe("a amendoim restaurante");
    expect(clean("restaurante sem peanut allergy", "restaurante sem peanut allergy")).toBe("restaurante sem peanut allergy");
    expect(clean("jantar com bruno", "jantar com Bruno")).toBe("jantar com bruno");
  });
  it("does not search when nothing is left", () => {
    expect(clean("alice@example.com")).toBeNull();
    expect(clean("Alice Ferreira", "x")).toBeNull();
    expect(clean("38.7223, -9.1393")).toBeNull();
    expect(clean("")).toBeNull();
  });
  it("keeps query strings on sources and drops only the hash and tracking parameters", () => {
    const sources = cleanSources([
      { url: "http://bad.test/" },
      { url: "https://example.com/event?id=42&utm_source=x&fbclid=1&gclid=2&UTM_medium=m#top", title: "A" },
      { url: "https://example.com/event?id=42", title: "duplicate" },
      ...[1, 2, 3, 4].map((n) => ({ url: `https://example${n}.com`, title: `Title ${n}` })),
    ]);
    expect(sources).toHaveLength(4);
    expect(sources[0]).toEqual({ title: "A", url: "https://example.com/event?id=42" });
  });
  it("uses a 20 second search timeout", async () => {
    expect(SEARCH_TIMEOUT_MS).toBe(20000);
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn((_u, o) => new Promise((_r, reject) => o.signal.addEventListener("abort", () => reject(new Error("aborted"))))));
    let done = false;
    const pending = searchWeb("u", "Museum hours", undefined, async () => true).then((r) => { done = true; return r; });
    await vi.advanceTimersByTimeAsync(19999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    expect((await pending).status).toBe("failed");
  });
  it("saves a preference after a web answer only when its words were typed by the user", () => {
    expect(typedByUser("Adoro trilhos e Sintra", "trilhos")).toBe(true);
    expect(typedByUser("Adoro peixe, também no Oceanário", "Oceanário")).toBe(true);
    expect(typedByUser("Adoro Sintra", "trilhos com vista")).toBe(false);
    expect(typedByUser("Quando abre o museu?", "visits the museum on Sundays")).toBe(false);
    expect(typedByUser("x", "")).toBe(false);
  });
  it("runs 8 ordinary questions and asserts the exact query that leaves the app", async () => {
    const questions: [string, string, string][] = [
      ["Há algum concerto a 27 de dezembro em Lisboa?", "concerto 27 dezembro Lisboa", "concerto 27 dezembro Lisboa"],
      ["A que horas abre o museu 25 de Abril?", "museu 25 de Abril horário", "museu 25 de Abril horário"],
      ["Que festivais há em 2027 em Portugal?", "festivais Portugal 2027", "festivais Portugal 2027"],
      ["Bons trilhos perto de Sintra?", "melhores trilhos perto de Sintra", "melhores trilhos perto de Sintra"],
      ["Where can I eat fish in Cascais?", "best fish restaurants Cascais", "best fish restaurants Cascais"],
      ["What is the weather in Porto on 1 January?", "Porto weather 1 January", "Porto weather 1 January"],
      ["When does the Oceanário close today? Email me at alice@example.com", "Oceanário closing time alice@example.com", "Oceanário closing time"],
      ["Is my friend's favourite pizzeria on Rua Augusta 12 open on Sunday?", "Alice Ferreira pizzeria Rua Augusta 12 Sunday opening hours", "pizzeria Sunday opening hours"],
    ];
    const sent: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_u: string, o: { body: string }) => { sent.push(JSON.parse(o.body).messages[0].content); return new Response(JSON.stringify({ choices: [{ message: { content: "ok", annotations: [] } }] })); }));
    for (const [typed, modelQuery, expected] of questions) {
      const query = sanitizeSearchQuery(modelQuery, snapshot, typed);
      expect(query).toBe(expected);
      await searchWeb("u", query!, undefined, async () => true);
    }
    expect(sent).toEqual(questions.map((q) => q[2]));
  });
});
