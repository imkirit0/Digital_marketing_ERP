import Link from "next/link";
import { PrintButton } from "@/components/form";
import { Empty, Head, Priority, Section, Status, Value } from "@/components/ui";
import { activeUsers, requireUser, visibleBranches } from "@/lib/auth";
import { q } from "@/lib/db";
import { monthlyReport } from "@/lib/queries";
import { reportFilter } from "@/lib/report-filter";
import { fmtDate, fmtDateTime, hours } from "@/lib/time";

export default async function Reports({ searchParams }: { searchParams: Promise<{ month?: string; branch?: string; employee?: string }> }) {
  const u = await requireUser(2);
  const f = reportFilter(u, await searchParams);
  const [r, branches, people] = await Promise.all([monthlyReport(q, f), visibleBranches(u), activeUsers()]);
  const branch = branches.find((b) => f.branches?.length === 1 && b.id === f.branches[0]);
  const person = people.find((p) => p.id === f.employee);
  const month = new Date(f.month + "-01T00:00:00Z").toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
  const query = new URLSearchParams({ month: f.month, branch: String(branch?.id ?? ""), employee: String(f.employee ?? "") });
  return (
    <>
      <Head title={`${month} report`}>
        <span>{branch?.name ?? "All branches"}, {person?.full_name ?? "everyone"}</span>
        <span className="row no-print"><PrintButton /><a href={`/reports/export?${query}`} className="btn btn-quiet">Download Excel</a></span>
      </Head>
      <form className="row no-print mb-5 items-end">
        <label className="field">Month<input type="month" name="month" className="input" defaultValue={f.month} /></label>
        <label className="field">Branch<select name="branch" className="input" defaultValue={branch?.id}><option value="">All branches</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
        <label className="field">Employee<select name="employee" className="input" defaultValue={f.employee ?? ""}><option value="">Everyone</option>{people.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}</select></label>
        <button className="btn btn-quiet">Show report</button>
      </form>
      <div className="kpis">
        <div className="kpi"><b>{r.published.length}</b>Published</div>
        <div className="kpi"><b>{r.meetings.length}</b>Meetings</div>
        <div className="kpi"><b>{hours(r.meetingMins)}</b>Meeting hours</div>
        <div className="kpi"><b>{r.shoots.length}</b>Shoots</div>
        <div className="kpi"><b>{hours(r.shootMins)}</b>Shoot hours</div>
        <div className="kpi"><b>{r.backlog.length}</b>Edits waiting now</div>
      </div>
      <Section title="Published output">
        {r.published.length ? <div className="table-wrap"><table><thead><tr><th>Date</th><th>Branch</th><th>Task</th><th>By</th><th>Proof</th></tr></thead>
          <tbody>{r.published.map((t) => <tr key={t.id}><td data-label="Date" className="whitespace-nowrap">{fmtDate(t.completed_at)}</td><td data-label="Branch">{t.branch}</td><td data-label="Task"><Link href={`/tasks/${t.id}`}>{t.title}</Link></td><td data-label="By">{t.owner}</td><td data-label="Proof">{Object.entries(t.proof as Record<string, string>).map(([k, v]) => <div key={k}>{k}: <Value v={v} /></div>)}</td></tr>)}</tbody></table></div> : <Empty>Nothing published in this period.</Empty>}
      </Section>
      <Section title="Branch meetings">
        {r.meetings.length ? <div className="table-wrap"><table><thead><tr><th>Date</th><th>Branch</th><th>Meeting</th><th>Organiser</th><th className="num">Minutes</th></tr></thead>
          <tbody>{r.meetings.map((m) => <tr key={m.id}><td data-label="Date" className="whitespace-nowrap">{fmtDate(m.start_at)}</td><td data-label="Branch">{m.branch}</td><td data-label="Meeting">{m.title}</td><td data-label="Organiser">{m.organizer}</td><td data-label="Minutes" className="num">{m.duration_mins}</td></tr>)}</tbody></table></div> : <Empty>No closed meetings in this period.</Empty>}
      </Section>
      <Section title="Video shoots">
        {r.shoots.length ? <div className="table-wrap"><table><thead><tr><th>Date</th><th>Branch</th><th>Shoot</th><th>Shooter</th><th className="num">Planned</th><th className="num">Actual min</th><th className="num">Travel</th><th>Overrun notes</th></tr></thead>
          <tbody>{r.shoots.map((s) => <tr key={s.id}><td data-label="Date" className="whitespace-nowrap">{fmtDate(s.start_at)}</td><td data-label="Branch">{s.branch}</td><td data-label="Shoot">{s.title}</td><td data-label="Shooter">{s.shooter}</td><td data-label="Planned" className="num">{s.planned_mins ?? "–"}</td><td data-label="Actual min" className="num">{s.duration_mins}</td><td data-label="Travel" className="num">{s.travel_mins}</td><td data-label="Overrun notes">{s.overrun_flag && `${s.duration_mins - s.planned_mins} min over. `}{s.reason}</td></tr>)}</tbody></table></div> : <Empty>No completed shoots in this period.</Empty>}
      </Section>
      <Section title="Edits waiting now">
        {r.backlog.length ? <div className="table-wrap"><table><thead><tr><th>Branch</th><th>Edit</th><th>Editor</th><th>Status</th><th>Due</th></tr></thead>
          <tbody>{r.backlog.map((t) => <tr key={t.id}><td data-label="Branch">{t.branch}</td><td data-label="Edit">{t.title}</td><td data-label="Editor">{t.owner}</td><td data-label="Status"><Status value={t.status} /></td><td data-label="Due">{fmtDateTime(t.due_at)}</td></tr>)}</tbody></table></div> : <Empty>No edits are waiting.</Empty>}
      </Section>
      <Section title="Priority changes">
        {r.priorities.length ? <div className="table-wrap"><table><thead><tr><th>When</th><th>Task</th><th>From</th><th>To</th><th>By</th><th>Reason</th></tr></thead>
          <tbody>{r.priorities.map((x, i) => <tr key={i}><td data-label="When" className="whitespace-nowrap">{fmtDateTime(x.at)}</td><td data-label="Task">{x.title}</td><td data-label="From"><Priority value={x.old} /></td><td data-label="To"><Priority value={x.new} /></td><td data-label="By">{x.actor}</td><td data-label="Reason">{x.detail}</td></tr>)}</tbody></table></div> : <Empty>No priority changes in this period.</Empty>}
        <p className="muted mt-3">Read these with task complexity and available capacity in mind. They don&apos;t measure individual performance.</p>
      </Section>
    </>
  );
}
