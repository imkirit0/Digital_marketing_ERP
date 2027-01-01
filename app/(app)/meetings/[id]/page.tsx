import { notFound } from "next/navigation";
import { Form, Submit } from "@/components/form";
import { Head, History, Section, TaskList } from "@/components/ui";
import { activeUsers, requireUser } from "@/lib/auth";
import { q } from "@/lib/db";
import { getTask, history } from "@/lib/queries";
import { canRunMeeting, canSeeBranch } from "@/lib/services";
import { fmtDateTime, istDate, istInput } from "@/lib/time";

export default async function Meeting({ params }: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  const id = Number((await params).id) || 0;
  const [m] = await q(`SELECT m.*, b.name AS branch, b.is_active AS branch_active, u.full_name AS organizer FROM meetings m JOIN branches b ON b.id=m.branch_id JOIN users u ON u.id=m.organizer_id WHERE m.id=$1`, [id]);
  if (!m || !canSeeBranch(u, m.branch_id)) notFound();
  const [people, names, ids, events] = await Promise.all([
    activeUsers(), q(`SELECT full_name FROM users WHERE id=ANY($1) ORDER BY id`, [m.attendee_ids]), q(`SELECT id FROM tasks WHERE meeting_id=$1 ORDER BY id`, [id]), history(q, "meeting", id),
  ]);
  const actions = (await Promise.all(ids.map((r) => getTask(q, r.id)))).filter((t) => !!t);
  const open = m.status === "scheduled";
  return (
    <>
      <Head title={m.title}><span className={`chip ${open ? "s-ready" : "s-completed"}`}>{open ? "Open" : `Closed, ${m.duration_mins} min`}</span></Head>
      <div className="cols">
        <div>
          <Section title="Minutes (MOM)">
            {open && canRunMeeting(u, m) ? (
              <Form hidden={{ meeting_id: id }}>
                <div className="grid2">
                  <label className="field">Started (IST)<input className="input" type="datetime-local" name="start_at" defaultValue={istInput(m.start_at ?? m.planned_at)} /></label>
                  <label className="field">Ended (IST)<input className="input" type="datetime-local" name="end_at" defaultValue={istInput(m.end_at)} /></label>
                </div>
                <label className="field">Minutes<textarea className="input" name="mom_notes" rows={10} defaultValue={m.mom_notes} placeholder="Decisions, problems raised, next steps" /></label>
                <div className="row"><Submit op="closeMeeting">Close meeting</Submit><Submit op="saveMeeting" kind="quiet">Save notes</Submit></div>
              </Form>
            ) : <p className="pre">{m.mom_notes || "No minutes yet."}</p>}
          </Section>
          <Section title="Action items" count={actions.length}>
            <TaskList tasks={actions} empty="No action items yet." />
            {m.branch_active && (
              <Form op="createTask" reset hidden={{ meeting_id: id, branch_id: m.branch_id, source_tag: "Meeting action" }} className="stack split">
                <label className="field">New action item<input className="input" name="title" /></label>
                <label className="field">Brief<textarea className="input" name="instructions" rows={2} placeholder="What was agreed, and what done looks like" /></label>
                <div className="grid2">
                  <label className="field">Owner<select className="input" name="assigned_to"><option value="">Decide later</option>{people.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}</select></label>
                  <label className="field">Due (IST)<input className="input" type="datetime-local" name="due_at" defaultValue={`${istDate(new Date(Date.now() + 2 * 86_400_000))}T17:30`} /></label>
                </div>
                <p className="muted">Source: Meeting action. It goes to Basil for the go-ahead unless you can give it yourself.</p>
                <div><Submit kind="quiet">Create task</Submit></div>
              </Form>
            )}
          </Section>
        </div>
        <div>
          <Section title="Details">
            <dl className="kv">
              <div><dt>Branch</dt><dd>{m.branch}</dd></div><div><dt>Type</dt><dd>{m.meeting_type}</dd></div><div><dt>Planned</dt><dd>{fmtDateTime(m.planned_at)}</dd></div>
              {m.start_at && <div><dt>Held</dt><dd>{fmtDateTime(m.start_at)}{m.end_at && ` to ${fmtDateTime(m.end_at)}`}</dd></div>}
              <div><dt>Organiser</dt><dd>{m.organizer}</dd></div><div><dt>Attendees</dt><dd>{names.map((n) => n.full_name).join(", ") || "None listed"}</dd></div>
            </dl>
          </Section>
          <Section title="History"><History events={events} /></Section>
        </div>
      </div>
    </>
  );
}
