// Privacy: persisted chat turns (chat_messages, plan_chat_messages) must not outlive the account.
// They cascade: users -> chat_sessions -> chat_messages, and users -> plan_chat_messages.
import { describe, expect, it, beforeAll } from "vitest";
import request from "supertest";
import { getTestApp } from "../helpers/testApp.js";
import { getDb } from "../../src/server/db/client.js";

const HDR = "X-PlanBuddy-Client";

describe("chat persistence is removed with the account", () => {
  let app: Awaited<ReturnType<typeof getTestApp>>;
  beforeAll(async () => {
    app = await getTestApp();
  });

  it("deleting the user leaves no chat_messages or chat_sessions", async () => {
    const agent = request.agent(app as never);
    const up = await agent.post("/api/auth/signup").set(HDR, "1").send({ email: "cascade@example.com", password: "password123" });
    const userId = up.body.user.id as string;
    const session = await agent.get("/api/chat/session");
    await agent.post(`/api/chat/session/${session.body.session.id}/messages`).set(HDR, "1").send({ content: "we love grilled fish" });
    const db = await getDb();
    const before = await db.query("SELECT count(*)::int AS n FROM chat_messages m JOIN chat_sessions s ON s.id = m.session_id WHERE s.user_id = $1", [userId]);
    expect(before.rows[0].n).toBeGreaterThan(0);
    await db.query("DELETE FROM users WHERE id = $1", [userId]);
    const after = await db.query("SELECT count(*)::int AS n FROM chat_messages WHERE session_id = $1", [session.body.session.id]);
    expect(after.rows[0].n).toBe(0);
    const sess = await db.query("SELECT count(*)::int AS n FROM chat_sessions WHERE user_id = $1", [userId]);
    expect(sess.rows[0].n).toBe(0);
  });
});
