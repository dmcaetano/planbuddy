import bcrypt from "bcryptjs";

const BCRYPT_COST = 12;
const BCRYPT_PREFIX = "$2";

/** "ok" = right password, "bad" = wrong password, "unverifiable" = this hash cannot be checked here. */
export type PasswordCheck = "ok" | "bad" | "unverifiable";

/** Hashes are ALWAYS bcrypt cost 12, on every server: the Worker can verify nothing else. */
export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_COST);
}

/**
 * Accounts made on the old Node server may carry an Argon2id hash (64 MB). A pure-JS check was measured on the real
 * Cloudflare Free plan on 2026-12-27: 7 of 11 runs were killed (error 1102), so it is not attempted.
 */
export async function checkPassword(password: string, hash: string): Promise<PasswordCheck> {
  if (!hash.startsWith(BCRYPT_PREFIX)) return "unverifiable";
  return (await bcrypt.compare(password, hash)) ? "ok" : "bad";
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return (await checkPassword(password, hash)) === "ok";
}

export type Loc = "en" | "pt-PT";
export const locFromAcceptLanguage = (h: string | null | undefined): Loc => (/^\s*pt/i.test(h ?? "") ? "pt-PT" : "en");

export const NEEDS_NEW_PASSWORD_MESSAGE: Record<Loc, string> = {
  en: "This account needs a new password. Ask the person who gave you access to PlanBuddy to set one.",
  "pt-PT": "Esta conta precisa de uma nova palavra-passe. Pede a quem te deu acesso ao PlanBuddy para a definir.",
};
