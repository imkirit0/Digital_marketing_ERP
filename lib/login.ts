import type { Q } from "./db";
import { Input, UserError } from "./form";
import { checkPassword, hashPassword } from "./password";
import { log } from "./services";

const DUMMY = hashPassword("no such user");
const WRONG = { error: "Username or password is wrong." };

/** Five wrong passwords lock the account for 15 minutes. */
export async function checkLogin(q: Q, f: Input): Promise<{ userId: number } | { error: string }> {
  let username: string, password: string;
  try {
    username = f.req("username", "Username", 40).toLowerCase();
    password = f.req("password", "Password", 200);
  } catch (e) {
    if (e instanceof UserError) return { error: e.message };
    throw e;
  }
  const [u] = await q(`SELECT *, (locked_until > now()) AS is_locked FROM users WHERE username=$1 AND is_active`, [username]);
  // Check a hash even for unknown names, so response time doesn't reveal which usernames exist.
  const ok = checkPassword(password, u?.password_hash ?? DUMMY);
  if (!u) return WRONG;
  if (u.is_locked) return { error: "Too many wrong attempts. Try again in 15 minutes." };
  if (!ok) {
    await q(
      `UPDATE users SET locked_until = CASE WHEN failed_logins>=4 THEN now()+interval '15 minutes' END,
         failed_logins = CASE WHEN failed_logins>=4 THEN 0 ELSE failed_logins+1 END WHERE id=$1`, [u.id]);
    await log(q, u.id, "security", null, "Failed sign-in");
    return WRONG;
  }
  await q(`UPDATE users SET failed_logins=0, locked_until=NULL WHERE id=$1`, [u.id]);
  return { userId: u.id };
}
