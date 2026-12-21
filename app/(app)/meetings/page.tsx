import Link from "next/link";
import { Form, Submit } from "@/components/form";
import { Empty, Head, Section } from "@/components/ui";
import { activeUsers, branchScope, requireUser, visibleBranches } from "@/lib/auth";
import { MEETING_TYPES } from "@/lib/config";
import { q } from "@/lib/db";
import { getTask } from "@/lib/queries";
import { canSeeBranch } from "@/lib/services";
import { fmtDateTime, istDate } from "@/lib/time";

export default async function Meetings({ searchParams }: { searchParams: Promise<{ task?: string }> }) {
  const u = await requireUser();
  const { scope, selected } = await branchScope(u);
  const found = await getTask(q, Number((await searchParams).task) || 0);
  const task = found?.stage_type === "meeting" && canSeeBranch(u, found.branch_id) ? found : null;
  const [rows, people, branches] = await Promise.all([
    q(`SELECT m.*, b.name AS branch, u.full_name AS organizer FROM meetings m JOIN branches b ON b.id=m.branch_id JOIN users u ON u.id=m.organizer_id
       WHERE ($1::int[] IS NULL OR m.branch_id=ANY($1)) ORDER BY m.status DESC, m.planned_at DESC LIMIT 200`, [scope]),
    activeUsers(), visibleBranches(u),
  ]);
  return (
    <>
      <Head title="Meetings">{u.approval_tier >= 1 && <a href="#new" className="btn btn-primary">Schedule a meeting</a>}</Head>
      <Section title="Meetings" count={rows.length}>
        {rows.length ? <div className="table-wrap"><table>
          <thead><tr><th>When</th><th>Meeting</th><th>Branch</th><th>Organiser</th><th className="num">Length</th><th>Status</th></tr></thead>
          <tbody>{rows.map((m) => <tr key={m.id}><td data-label="When" className="whitespace-nowrap">{fmtDateTime(m.start_at ?? m.planned_at)}</td><td data-label="Meeting"><Link href={`/meetings/${m.id}`} className="title">{m.title}</Link></td><td data-label="Branch">{m.branch}</td><td data-label="Organiser">{m.organizer}</td><td data-label="Length" className="num">{m.duration_mins ? `${m.duration_mins} min` : "–"}</td><td data-label="Status">{m.status === "completed" ? "Closed" : m.planned_at < new Date() ? <span className="late">Needs minutes</span> : "Scheduled"}</td></tr>)}</tbody>
        </table></div> : <Empty>No meetings yet.</Empty>}
      </Section>
      {u.approval_tier >= 1 && (
        <Section title="Schedule a meeting" id="new">
          <Form key={task?.id} op="createMeeting" hidden={{ task_id: task?.id }}>
            <div className="grid2">
              <label className="field">Title<input className="input" name="title" defaultValue={task?.project} /></label>
              <label className="field">Branch<select className="input" name="branch_id" defaultValue={task?.branch_id ?? selected ?? undefined}>{branches.filter((b) => b.is_active).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
              <label className="field">Type<select className="input" name="meeting_type">{MEETING_TYPES.map((x) => <option key={x}>{x}</option>)}</select></label>
              <label className="field">Date and time (IST)<input className="input" type="datetime-local" name="planned_at" defaultValue={`${istDate()}T16:00`} /></label>
            </div>
            <fieldset><legend>Attendees</legend><div className="row">{people.map((p) => <label key={p.id} className="check"><input type="checkbox" name="attendee_ids" value={p.id} defaultChecked={p.id === u.id} /> {p.full_name}</label>)}</div></fieldset>
            <div><Submit>Schedule meeting</Submit></div>
          </Form>
        </Section>
      )}
    </>
  );
}
