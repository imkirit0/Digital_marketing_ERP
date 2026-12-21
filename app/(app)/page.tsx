import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";

export default async function Home() {
  const u = await requireUser();
  redirect(["/today", "/today", "/control", "/executive"][u.approval_tier]);
}
