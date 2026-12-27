import { afterEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ query: vi.fn(), env: { OPENROUTER_API_KEY: "test-key", WEB_SEARCH_ENABLED: true } }));
vi.mock("../../src/server/db/client.js", () => ({ getDb: async () => ({ query: mocks.query }) }));
vi.mock("../../src/server/env.js", () => ({ env: mocks.env }));
import { searchWeb } from "../../src/server/chat/webSearch.js";
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); mocks.env.WEB_SEARCH_ENABLED = true; mocks.query.mockReset(); });
describe("web provider boundary", () => {
  it("sends only the validated query with the required provider configuration and cleans citations", async () => {
    mocks.query.mockResolvedValue({ rows: [{ count: 1 }] });
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: "Found", annotations: [{ url: "https://museum.example/?private=1&utm_source=x#fragment", title: "Museum" }, { url: "http://unsafe.example" }] } }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await searchWeb("owner", "Museum opening hours");
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body).toEqual({ usage: { include: true }, model: "deepseek/deepseek-v4-flash", reasoning: { enabled: false }, messages: [{ role: "user", content: "Museum opening hours" }], plugins: [{ id: "web", engine: "parallel", max_results: 4 }] });
    expect(result.sources).toEqual([{ title: "Museum", url: "https://museum.example/?private=1" }]);
    expect(mocks.query.mock.calls[0][1][0]).toBe("owner");
  });
  it("does not call the provider when the database quota is exhausted or search is off", async () => {
    const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock); mocks.query.mockResolvedValue({ rows: [] });
    expect((await searchWeb("owner", "Museum hours")).status).toBe("limit");
    mocks.env.WEB_SEARCH_ENABLED = false;
    expect((await searchWeb("owner", "Museum hours")).status).toBe("off");
    expect(fetchMock).not.toHaveBeenCalled(); expect(mocks.query).toHaveBeenCalledTimes(1);
  });
  it("fails closed on provider failure and timeout", async () => {
    mocks.query.mockResolvedValue({ rows: [{ count: 1 }] });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("unavailable")));
    expect((await searchWeb("owner", "Museum hours")).status).toBe("failed");
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn((_url, options) => new Promise((_resolve, reject) => options.signal.addEventListener("abort", () => reject(new Error("aborted"))))));
    const pending = searchWeb("owner", "Museum hours"); await vi.advanceTimersByTimeAsync(20001);
    expect((await pending).status).toBe("failed");
  });
});
