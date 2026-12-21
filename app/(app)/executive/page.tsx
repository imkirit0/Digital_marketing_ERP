import Link from "next/link";
import { QuickApprove } from "@/components/quick-approve";
import { Empty, Head, Section } from "@/components/ui";
import { branchScope, requireUser } from "@/lib/auth";
import { q } from "@/lib/db";
import { approvalQueue, audits, controlKpis, monthlyReport, slotNotes } from "@/lib/queries";
import { fmtDate, hours, istDate, greeting } from "@/lib/time";

export default async function Executive() {
  const u = await requireUser(3);
  const { scope } = await branchScope(u);
  const today = istDate(), month = today.slice(0, 7);
  const [queue, report, found, notes, k, health] = await Promise.all([
    approvalQueue(q, 3, scope), monthlyReport(q, { month, branches: scope, employee: null }), audits(q, scope, `${month}-01`, today), slotNotes(q, today), controlKpis(q, scope),
    q(`SELECT b.id, b.name, (count(t.id) FILTER (WHERE t.status NOT IN ('completed','locked')))::int AS open,
         (count(t.id) FILTER (WHERE t.status NOT IN ('completed','locked') AND t.due_at<now()))::int AS overdue
       FROM branches b LEFT JOIN tasks t ON t.branch_id=b.id AND t.stage_type NOT IN ('parent','approval')
       WHERE b.is_active AND ($1::int[] IS NULL OR b.id=ANY($1)) GROUP BY b.id ORDER BY overdue DESC, b.name`, [scope]),
  ]);
  const reasons = Object.entries(Object.groupBy(found, (a) => a.dropoff)).map(([r, list]) => ({ r, n: list!.length, leads: list!.reduce((s, a) => s + a.leads_checked, 0) })).sort((a, b) => b.n - a.n);
  const top = Math.max(1, ...reasons.map((r) => r.n));
  const link = `/reports?month=${month}`;

  return (
    <>
      <Head title={`${greeting()}, ${u.full_name}`} sub={`${fmtDate(new Date())} · Executive view`} />
      <Section title="For your sign-off" count={queue.length}>
        {queue.length ? queue.map((t) => <QuickApprove key={t.id} task={t} user={u} />) : <Empty>Nothing needs your sign-off.</Empty>}
      </Section>
      <div className="kpis">
        <Link href={link} className="kpi"><b>{report.published.length}</b>Published this month</Link>
        <Link href={link} className="kpi"><b>{hours(report.shootMins)}</b>Shoot hours</Link>
        <Link href={link} className="kpi"><b>{hours(report.meetingMins)}</b>Meeting hours</Link>
        <Link href="/tasks?show=overdue" className={`kpi ${k.overdue ? "hot" : "zero"}`}><b>{k.overdue}</b>Overdue tasks</Link>
      </div>
      <Section title="Why sales dropped this month">
        {reasons.length ? (
          <table>
            <thead><tr><th>Reason</th><th>Findings</th><th className="num">Leads checked</th></tr></thead>
            <tbody>{reasons.map((r) => (
              <tr key={r.r}><td data-label="Reason">{r.r}</td><td data-label="Findings"><div className="flex items-center gap-2"><span className="tnum w-5">{r.n}</span><div className="meter grow"><i style={{ width: `${(r.n / top) * 100}%` }} /></div></div></td><td data-label="Leads checked" className="num">{r.leads}</td></tr>
            ))}</tbody>
          </table>
        ) : <Empty>No market findings logged this month.</Empty>}
        {found.filter((a) => a.suggested_action).slice(0, 5).map((a) => (
          <div key={a.id} className="split"><b>{a.suggested_action}</b><p className="muted">{a.branch}, {a.dropoff}: {a.feedback}</p></div>
        ))}
        {notes.filter((n) => n.slot === 4).map((n) => <div key={n.user_id} className="split"><b>{n.full_name}&apos;s end-of-day summary</b><p className="pre">{n.note}</p></div>)}
        <p className="split"><Link href="/market">All findings</Link></p>
      </Section>
      <Section title="Branch health">
        <table>
          <thead><tr><th>Branch</th><th className="num">Open tasks</th><th className="num">Overdue</th></tr></thead>
          <tbody>{health.map((b) => <tr key={b.id}><td data-label="Branch"><Link href={`/branches/${b.id}`}>{b.name}</Link></td><td data-label="Open tasks" className="num">{b.open}</td><td data-label="Overdue" className={`num ${b.overdue ? "late" : ""}`}>{b.overdue}</td></tr>)}</tbody>
        </table>
      </Section>
    </>
  );
}
