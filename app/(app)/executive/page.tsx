import Link from "next/link";
import { GateCard } from "@/components/gate-card";
import { Empty, Head, Section, TaskList } from "@/components/ui";
import { branchScope, requireUser } from "@/lib/auth";
import { q } from "@/lib/db";
import { audits, branchHealth, controlKpis, gateQueue, monthlyReport, slotNotes } from "@/lib/queries";
import { fmtDate, hours, istDate, greeting } from "@/lib/time";

export default async function Executive() {
  const u = await requireUser(3);
  const { scope } = await branchScope(u);
  const today = istDate(), month = today.slice(0, 7);
  const [queue, report, found, notes, k, health] = await Promise.all([
    gateQueue(q, scope), monthlyReport(q, { month, branches: scope, employee: null }), audits(q, scope, `${month}-01`, today), slotNotes(q, today), controlKpis(q, scope),
    branchHealth(q, scope),
  ]);
  const reasons = Object.entries(Object.groupBy(found, (a) => a.dropoff)).map(([r, list]) => ({ r, n: list!.length, leads: list!.reduce((s, a) => s + a.leads_checked, 0) })).sort((a, b) => b.n - a.n);
  const top = Math.max(1, ...reasons.map((r) => r.n));
  const link = `/reports?month=${month}`;
  const forwarded = queue.filter((t) => t.forwarded_to.includes(u.id));
  const pending = queue.filter((t) => !t.forwarded_to.includes(u.id));

  return (
    <>
      <Head title={`${greeting()}, ${u.full_name}`} sub={`${fmtDate(new Date())} · Executive view (read-only)`} />
      <p className="muted mb-5">Routine approvals run without you: Basil gives the go-ahead (Gate 1) and Shehshadi signs off creatives (Gate 2). You see work here when it is forwarded or escalated to you, and you can use the urgent override when something can&apos;t wait.</p>
      {forwarded.length > 0 && (
        <Section title="Forwarded or escalated to you" count={forwarded.length}>{forwarded.map((t) => <GateCard key={t.id} task={t} user={u} />)}</Section>
      )}
      <div className="kpis">
        <Link href="/approvals" className={`kpi ${k.scope ? "" : "zero"}`}><b>{k.scope}</b>Awaiting go-ahead</Link>
        <Link href="/approvals" className={`kpi ${k.creative ? "" : "zero"}`}><b>{k.creative}</b>In Creative QA</Link>
        <Link href="/approvals" className={`kpi ${k.sla ? "hot" : "zero"}`}><b>{k.sla}</b>Waiting over 24 h</Link>
        <Link href="/approvals" className={`kpi ${k.overrides ? "" : "zero"}`}><b>{k.overrides}</b>Your overrides (30 days)</Link>
      </div>
      <Section title="Pending at a gate" count={pending.length}>
        <TaskList tasks={pending} empty="Nothing is waiting at a gate." />
        {pending.length > 0 && <p className="split"><Link href="/approvals">Open approvals to use the urgent override</Link></p>}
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
