"use server";
import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/db";
import { Denied, Input, UserError } from "@/lib/form";
import { OPS, log, type OpName, type Result } from "@/lib/services";
import { createSession, currentUser, endSession, mustChangePassword, setBranchCookie } from "@/lib/auth";
import { checkLogin } from "@/lib/login";

export type Reply = Partial<Result> & { error?: string };

/** The single write endpoint. Each operation checks its own permissions and runs in one transaction. */
export async function run(op: string, data: FormData): Promise<Reply> {
  const user = await currentUser();
  if (!user) return { redirect: "/login" };
  if (!Object.hasOwn(OPS, op)) return { error: "Unknown action." };
  if (mustChangePassword(user) && op !== "changePassword") return { error: "Change your temporary password first." };
  const db = await getDb();
  try {
    const result = await db.tx((q) => OPS[op as OpName](q, user, new Input(data)));
    revalidatePath("/", "layout");
    return result;
  } catch (e) {
    // Logged outside the transaction, which has just been rolled back.
    if (e instanceof Denied) await log(db.q, user.id, "security", null, "Denied", `${op}: ${e.message}`);
    if (e instanceof UserError) return { error: e.message };
    console.error(`Operation ${op} failed`, e);
    return { error: "Something went wrong and nothing was saved. Try again." };
  }
}

export async function login(data: FormData): Promise<Reply> {
  const r = await checkLogin((await getDb()).q, new Input(data));
  if ("error" in r) return r;
  await createSession(r.userId);
  return { redirect: "/" };
}

export async function logout(): Promise<Reply> {
  await endSession();
  return { redirect: "/login" };
}

export async function chooseBranch(data: FormData): Promise<Reply> {
  await setBranchCookie(String(data.get("branch") ?? ""));
  revalidatePath("/", "layout");
  return {};
}
