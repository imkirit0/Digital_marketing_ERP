import ExcelJS from "exceljs";
import type { NextRequest } from "next/server";
import { currentUser, mustChangePassword } from "@/lib/auth";
import { STATUS } from "@/lib/config";
import { q } from "@/lib/db";
import { isHttps } from "@/lib/form";
import { monthlyReport } from "@/lib/queries";
import { reportFilter } from "@/lib/report-filter";
import { fmtDate, fmtDateTime } from "@/lib/time";

export async function GET(req: NextRequest) {
  const u = await currentUser();
  if (!u || mustChangePassword(u)) return new Response("Sign in first.", { status: 401 });
  if (u.approval_tier < 2) return new Response("You don't have permission to export reports.", { status: 403 });
  const s = req.nextUrl.searchParams;
  const f = reportFilter(u, { month: s.get("month"), branch: s.get("branch"), employee: s.get("employee") });
  const r = await monthlyReport(q, f);

  const wb = new ExcelJS.Workbook();
  const sheet = (name: string, headers: string[], rows: unknown[][]) => {
    const ws = wb.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1 }] });
    ws.addRow(headers).font = { bold: true };
    for (const row of rows) ws.addRow(row.map((v) => (typeof v === "string" && isHttps(v) ? { text: v, hyperlink: v } : v)));
    ws.columns.forEach((c, i) => (c.width = Math.min(60, Math.max(12, headers[i].length + 2, ...rows.map((x) => String(x[i] ?? "").length + 2)))));
  };
  sheet("Summary", ["Measure", "Value"], [
    ["Month", f.month], ["Published tasks", r.published.length], ["Meetings", r.meetings.length], ["Meeting hours", r.meetingMins / 60],
    ["Shoots", r.shoots.length], ["Shoot hours", r.shootMins / 60], ["Edits waiting (as of today)", r.backlog.length], ["Priority changes", r.priorities.length],
  ]);
  const proofs = [...new Set(r.published.flatMap((t) => Object.keys(t.proof)))];
  sheet("Published", ["Date", "Branch", "Task", "By", ...proofs],
    r.published.map((t) => [fmtDate(t.completed_at), t.branch, t.title, t.owner, ...proofs.map((k) => (["CPL", "ROAS"].includes(k) && t.proof[k] ? Number(t.proof[k]) : t.proof[k] ?? ""))]));
  sheet("Meetings", ["Date", "Branch", "Meeting", "Organiser", "Minutes", "MOM"], r.meetings.map((m) => [fmtDate(m.start_at), m.branch, m.title, m.organizer, m.duration_mins, m.mom_notes]));
  sheet("Shoots", ["Date", "Branch", "Shoot", "Shooter", "Planned min", "Actual min", "Travel min", "Minutes over plan", "Reason", "Raw footage"],
    r.shoots.map((x) => [fmtDate(x.start_at), x.branch, x.title, x.shooter, x.planned_mins, x.duration_mins, x.travel_mins, x.overrun_flag ? x.duration_mins - x.planned_mins : "", x.reason ?? "", x.raw_url ?? ""]));
  sheet("Edit backlog", ["Branch", "Edit", "Editor", "Status", "Due"], r.backlog.map((t) => [t.branch, t.title, t.owner, STATUS[t.status], fmtDateTime(t.due_at)]));
  sheet("Priority changes", ["When", "Branch", "Task", "From", "To", "By", "Reason"], r.priorities.map((x) => [fmtDateTime(x.at), x.branch, x.title, x.old ?? "Unprioritised", x.new, x.actor, x.detail]));

  return new Response((await wb.xlsx.writeBuffer()) as ArrayBuffer, {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="marketing-report-${f.month}.xlsx"`,
      "Cache-Control": "private, no-store",
    },
  });
}
