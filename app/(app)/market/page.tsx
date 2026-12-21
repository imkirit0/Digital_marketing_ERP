import Link from "next/link";
import { redirect } from "next/navigation";
import { Form, Submit } from "@/components/form";
import { Empty, Head, Section, Status } from "@/components/ui";
import { branchScope, requireUser, visibleBranches } from "@/lib/auth";
import { ACTIVITIES, DAILY_PLAN, DROPOFFS, SOURCES } from "@/lib/config";
import { q } from "@/lib/db";
import { audits, getTask, slotNotes } from "@/lib/queries";
import { canAudit, canSeeBranch } from "@/lib/services";
import { fmtDate, istDate } from "@/lib/time";

const isDay = (s?: string) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(+new Date(s));
const Options = ({ of }: { of: readonly string[] }) => of.map((x) => <option key={x}>{x}</option>);

export default async function Market({ searchParams }: { searchParams: Promise<{ task?: string; from?: string; to?: string }> }) {
  const u = await requireUser();
  if (!canAudit(u)) redirect("/");
  const f = await searchParams;
  const { scope, selected } = await branchScope(u);
  const today = istDate();
  const from = isDay(f.from) ? f.from! : istDate(new Date(Date.now() - 30 * 86_400_000)), to = isDay(f.to) ? f.to! : today;
  const foundTask = await getTask(q, Number(f.task) || 0);
  const task = foundTask?.stage_type === "audit" && canSeeBranch(u, foundTask.branch_id) ? foundTask : null;
  const [rows, todays, notes, branches] = await Promise.all([audits(q, scope, from, to), audits(q, scope, today, today), slotNotes(q, today), visibleBranches(u)]);
  const tally = (key: string) => Object.entries(Object.groupBy(todays, (a) => a[key])).map(([k, v]) => `${k} ${v!.length}`).join(", ");
  return (
    <>
      <Head title="Market audits" />
      <div className="cols">
        <Section title={task ? `Log a finding for ${task.title}` : "Log a finding"}>
          <Form op="logAudit" reset hidden={{ task_id: task?.id }}>
            <div className="grid2">
              <label className="field">Branch<select className="input" name="branch_id" defaultValue={task?.branch_id ?? selected ?? undefined}>{branches.filter((b) => b.is_active).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
              <label className="field">Date<input className="input" type="date" name="audit_date" defaultValue={today} /></label>
              <label className="field">Activity<select className="input" name="activity"><Options of={ACTIVITIES} /></select></label>
              <label className="field">Lead source<select className="input" name="source_tag"><Options of={SOURCES} /></select></label>
              <label className="field">Why they dropped off<select className="input" name="dropoff"><Options of={DROPOFFS} /></select></label>
              <label className="field">Leads checked<input className="input" name="leads_checked" inputMode="numeric" /></label>
            </div>
            <label className="field">What you found<textarea className="input" name="feedback" rows={3} /></label>
            <div className="grid2">
              <label className="field">Suggested action <small>optional</small><input className="input" name="suggested_action" /></label>
              <label className="field">Meta Campaign ID <small>optional</small><input className="input" name="campaign_ref" /></label>
            </div>
            <label className="check"><input type="checkbox" name="flagged" /> Alert Shehshadi and Basil</label>
            <div className="row"><Submit>Log finding</Submit>{task && <Link href={`/tasks/${task.id}`}>Back to the audit task</Link>}</div>
          </Form>
        </Section>
        <Section title="Today's summary">
          {todays.length ? <dl className="kv"><div><dt>Findings</dt><dd>{todays.length}, from {todays.reduce((n, a) => n + a.leads_checked, 0)} leads checked</dd></div><div><dt>Sources</dt><dd>{tally("source_tag")}</dd></div><div><dt>Drop-off reasons</dt><dd>{tally("dropoff")}</dd></div></dl> : <Empty>Nothing logged today.</Empty>}
          {notes.map((n) => <div key={`${n.user_id}-${n.slot}`} className="split"><b>{DAILY_PLAN.analyst[n.slot - 1].title}</b><p className="pre">{n.note}</p></div>)}
        </Section>
      </div>
      <Section title="Findings" count={rows.length}>
        <form className="row mb-4 items-end"><label className="field">From<input type="date" name="from" className="input" defaultValue={from} /></label><label className="field">To<input type="date" name="to" className="input" defaultValue={to} /></label><button className="btn btn-quiet">Filter</button></form>
        {rows.length ? <div className="table-wrap"><table>
          <thead><tr><th>Date</th><th>Branch</th><th>Activity</th><th>Source</th><th>Reason</th><th className="num">Leads</th><th>Finding</th><th>Marketing task</th></tr></thead>
          <tbody>{rows.map((a) => (
            <tr key={a.id}><td data-label="Date" className="whitespace-nowrap">{fmtDate(a.audit_date)}</td><td data-label="Branch">{a.branch}</td><td data-label="Activity">{a.activity}</td><td data-label="Source">{a.source_tag}</td><td data-label="Reason">{a.dropoff}</td><td data-label="Leads" className="num">{a.leads_checked}</td>
              <td data-label="Finding" className="min-w-60">{a.flagged && !a.linked_task_id && <b className="late">Alert. </b>}{a.feedback}{a.suggested_action && <p className="muted">Suggested: {a.suggested_action}</p>}{a.campaign_ref && <p className="muted">Campaign {a.campaign_ref}</p>}</td>
              <td data-label="Marketing task">{a.linked_task_id ? <Link href={`/tasks/${a.linked_task_id}`}><Status value={a.task_status} /></Link> : <Form op="convertAudit" hidden={{ audit_id: a.id }}><Submit kind="quiet">Convert to marketing task</Submit></Form>}</td></tr>
          ))}</tbody>
        </table></div> : <Empty>No findings between these dates.</Empty>}
      </Section>
    </>
  );
}
