import { logger } from "../logger.js";
import { checkPassword } from "./passwords.js";

export type LoginCheck = "ok" | "bad" | "needs_new_password";

/** A stored hash we cannot verify here is "needs_new_password", never "bad": nobody is told they typed it wrong. */
export async function checkLogin(user: { id: string; passwordHash: string }, password: string): Promise<LoginCheck> {
  const result = await checkPassword(password, user.passwordHash);
  if (result !== "unverifiable") return result;
  logger.warn("login refused: stored password hash cannot be verified here, account needs a new password", { userId: user.id });
  return "needs_new_password";
}
