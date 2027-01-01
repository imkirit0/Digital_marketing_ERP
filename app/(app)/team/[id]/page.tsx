import { notFound } from "next/navigation";
import { Form, Submit } from "@/components/form";
import { Empty, Head, History, Section, Status } from "@/components/ui";
import { UserForm } from "@/components/user-form";
import { activeUsers, requireUser, visibleBranches } from "@/lib/auth";
import { q } from "@/lib/db";
import { history } from "@/lib/queries";
import { canManage } from "@/lib/services";
import { fmtDateTime } from "@/lib/time";

/** Also the leave hand-over screen, which everyone can open for themselves. */
export default async function Person({ params }: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  const id = Number((await params).id) || 0;
  if (id !== u.id && u.approval_tier < 2) notFound();
  const [p] = await q(
    `SELECT id, username, full_name, role_title, role, approval_tier, skills, backup_ids, branch_ids, is_on_leave, is_active,
       can_scope_approve, can_creative_approve, can_override FROM users WHERE id=$1`, [id]);
  if (!p) notFound();
  const [tasks, people, branches, events] = await Promise.all([
    q(`SELECT t.id, t.title, t.status, t.due_at FROM tasks t WHERE t.assigned_to=$1 AND t.status<>'completed' AND t.stage_type NOT IN ('parent','approval','scope')
       AND ($2::int[] IS NULL OR t.branch_id=ANY($2)) ORDER BY (t.status='locked'), t.due_at`, [id, u.branch_ids]),
    activeUsers(), visibleBranches(u), history(q, "user", id),
  ]);
  const backups = people.filter((x) => p.backup_ids.includes(x.id));
  const others = u.approval_tier >= 2 ? people.filter((x) => x.id !== id && !p.backup_ids.includes(x.id)) : [];
  return (
    <>
      <Head title={p.full_name}>
        {(id === u.id || canManage(u, p)) && <Form op="toggleLeave" hidden={{ user_id: id }} className="row">{p.is_on_leave && <span className="chip s-pending_approval">On leave</span>}<Submit kind="quiet">{p.is_on_leave ? "Mark as back" : "Mark as on leave"}</Submit></Form>}
      </Head>
      <Section title="Unfinished tasks" count={tasks.length}>
        {!tasks.length ? <Empty>No unfinished tasks.</Empty> : !backups.length && !others.length ? <Empty>No backup is set, so ask Basil to reassign these.</Empty> : (
          <Form op="handOver" hidden={{ user_id: id }}>
            <ul>{tasks.map((t) => (
              <li key={t.id}><label className="check py-1"><input type="checkbox" name="task_ids" value={t.id} defaultChecked={p.is_on_leave && t.status !== "locked"} /><span>{t.title} <Status value={t.status} /> <span className="muted">due {fmtDateTime(t.due_at)}</span></span></label></li>
            ))}</ul>
            <label className="field max-w-sm">Hand over to
              <select className="input" name="backup_id">
                <optgroup label="Backups">{backups.map((x) => <option key={x.id} value={x.id}>{x.full_name}{x.is_on_leave ? " (on leave)" : ""}</option>)}</optgroup>
                {others.length > 0 && <optgroup label="Everyone else">{others.map((x) => <option key={x.id} value={x.id}>{x.full_name}{x.is_on_leave ? " (on leave)" : ""}</option>)}</optgroup>}
              </select>
            </label>
            <p className="muted">Ownership stays with the backup until Basil reassigns it. The history keeps the original owner.</p>
            <div><Submit>Hand over ticked tasks</Submit></div>
          </Form>
        )}
      </Section>
      {canManage(u, p) && <Section title="Account"><UserForm person={p} people={people} branches={branches} viewerTier={u.approval_tier} /></Section>}
      <Section title="History"><History events={events} /></Section>
    </>
  );
}
