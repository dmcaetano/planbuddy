import { beforeAll, describe, expect, it } from "vitest";
import { getTestWorkerApp, WorkerAgent } from "../helpers/testWorkerApp.js";
import { createUser, getUserByEmail } from "../../src/server/users/repo.js";
import { checkPassword, hashPassword } from "../../src/server/auth/passwords.js";

// The shape the old Node server stored: argon2id, 64 MB, t=3, p=4.
const OLD_HASH = "$argon2id$v=19$m=65536,t=3,p=4$MDEyMzQ1Njc4OWFiY2RlZg$3q2+796tvu/erb7v3q2+796tvu/erb7v3q2+796tvu8";

describe("accounts with an old Argon2id hash", () => {
  let worker: Awaited<ReturnType<typeof getTestWorkerApp>>;
  beforeAll(async () => {
    worker = await getTestWorkerApp();
  });
  const login = (email: string, password: string, headers?: Record<string, string>) =>
    new WorkerAgent(worker).post("/api/auth/login", { email, password }, headers);

  it("get a distinct message in the user's language, never 'invalid password'", async () => {
    await createUser("old@example.com", OLD_HASH);
    expect(await checkPassword("password123", OLD_HASH)).toBe("unverifiable");
    const en = await login("old@example.com", "password123");
    expect(en.status).toBe(401);
    expect(en.body).toMatchObject({ code: "needs_new_password" });
    expect((en.body as { error: string }).error).toMatch(/new password/);
    const pt = await login("old@example.com", "password123", { "accept-language": "pt-PT,pt;q=0.9" });
    expect((pt.body as { error: string }).error).toMatch(/nova palavra-passe/);
    expect((await getUserByEmail("old@example.com"))!.passwordHash).toBe(OLD_HASH);
  }, 30_000);

  it("new hashes are always bcrypt cost 12, and log in as before", async () => {
    const hash = await hashPassword("password123");
    expect(hash).toMatch(/^\$2[aby]\$12\$/);
    await createUser("bc@example.com", hash);
    expect((await login("bc@example.com", "password123")).status).toBe(200);
    const bad = await login("bc@example.com", "wrongwrong");
    expect(bad.status).toBe(401);
    expect(bad.body).toMatchObject({ error: "Invalid email or password" });
  }, 30_000);
});
