import "server-only";
import { cache } from "react";
import { createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getDb, q } from "./db";
import { canSeeBranch, runRecurring, sweepAlerts, type User } from "./services";
import type { Scope } from "./queries";

const COOKIE = "session";
const DAYS = 14;
const hash = (t: string) => createHash("sha256").update(t).digest("hex");
const COOKIE_OPTS = { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/" } as const;

export const currentUser = cache(async (): Promise<User | null> => {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token) return null;
  const [u] = await q<User>(
    `SELECT u.id, username, full_name, role_title, role, approval_tier, skills, backup_ids, branch_ids, is_on_leave, is_active, must_change_password,
       can_scope_approve, can_creative_approve, can_override
     FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now() AND u.is_active`, [hash(token)]);
  return u ?? null;
});

/** Temporary passwords must be replaced before anything else. Relaxed in local development so all 14 logins can be tried quickly. */
export const mustChangePassword = (u: User) => u.must_change_password && process.env.NODE_ENV === "production";

/**
 * Today's routine work, then time-based alerts. Both work in whole days or hours, so checking at most once a minute
 * per server is enough, and saves those round trips on every other page and click.
 */
const SWEEP_EVERY_MS = 60_000;
const timer = globalThis as unknown as { __lastSweep?: number };
const sweep = cache(async () => {
  if (Date.now() - (timer.__lastSweep ?? 0) < SWEEP_EVERY_MS) return;
  timer.__lastSweep = Date.now();
  const db = await getDb();
  try {
    await runRecurring(db);
    await sweepAlerts(db.q);
  } catch (e) {
    timer.__lastSweep = 0; // try again on the next request
    throw e;
  }
});

/** Every page calls this. Layouts don't re-run on navigation, so they can't be the guard. */
export async function requireUser(minTier = 0, opts: { passwordPage?: boolean } = {}): Promise<User> {
  const u = await currentUser();
  if (!u) redirect("/login");
  if (mustChangePassword(u) && !opts.passwordPage) redirect("/me");
  if (u.approval_tier < minTier) redirect("/");
  await sweep();
  return u;
}

export async function createSession(userId: number) {
  const token = randomBytes(32).toString("base64url");
  await q(`DELETE FROM sessions WHERE expires_at<now()`);
  await q(`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1,$2, now()+interval '${DAYS} days')`, [hash(token), userId]);
  (await cookies()).set(COOKIE, token, { ...COOKIE_OPTS, maxAge: DAYS * 86400 });
}
export async function endSession() {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  if (token) await q(`DELETE FROM sessions WHERE token_hash=$1`, [hash(token)]);
  jar.delete(COOKIE);
}

/** The branch picked in the header, or every branch this person may see. */
export async function branchScope(u: User): Promise<{ scope: Scope; selected: number | null }> {
  const id = Number((await cookies()).get("branch")?.value);
  return id && canSeeBranch(u, id) ? { scope: [id], selected: id } : { scope: u.branch_ids, selected: null };
}
export const setBranchCookie = async (id: string) => {
  (await cookies()).set("branch", /^\d{1,9}$/.test(id) ? id : "", { ...COOKIE_OPTS, maxAge: 365 * 86400 });
};
export const visibleBranches = (u: User) =>
  q(`SELECT * FROM branches WHERE ($1::int[] IS NULL OR id=ANY($1)) ORDER BY is_active DESC, name`, [u.branch_ids]);
export const activeUsers = () =>
  q(`SELECT id, full_name, role, role_title, approval_tier, branch_ids, is_on_leave, backup_ids, can_scope_approve, can_creative_approve, can_override
     FROM users WHERE is_active ORDER BY id`);
