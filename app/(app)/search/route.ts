import type { NextRequest } from "next/server";
import { currentUser, mustChangePassword } from "@/lib/auth";
import { q } from "@/lib/db";
import { search } from "@/lib/queries";

export async function GET(req: NextRequest) {
  const u = await currentUser();
  if (!u || mustChangePassword(u)) return new Response("Sign in first.", { status: 401 });
  const term = (req.nextUrl.searchParams.get("q") ?? "").trim().slice(0, 100);
  return Response.json(term.length < 2 ? [] : await search(q, u.branch_ids, term));
}
