import type { Row } from "@/lib/db";
import { PRIORITIES, TASK_SOURCES } from "@/lib/config";
import type { User } from "@/lib/services";
import { istDate } from "@/lib/time";
import { Form, Submit } from "./form";
import { RepeatFields } from "./repeat-fields";

/** v5.2 §1: open to every team member. Branch, Brief and Source Tag are required; the creator is the signed-in user. */
export function TaskForm({ user, branches, people, selected, meetingId, defaultSource }: {
  user: User; branches: Row[]; people: Row[]; selected: number | null; meetingId?: number; defaultSource?: string;
}) {
  return (
    <Form op="createTask" hidden={{ meeting_id: meetingId }} reset>
      <div className="grid2">
        <label className="field">Branch<select className="input" name="branch_id" defaultValue={selected ?? ""}>
          <option value="" disabled>Choose a branch</option>
          {branches.filter((b) => b.is_active).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
        <label className="field">Source tag <small>where this work came from</small><select className="input" name="source_tag" defaultValue={defaultSource ?? ""}>
          <option value="" disabled>Choose a source</option>{TASK_SOURCES.map((s) => <option key={s}>{s}</option>)}</select></label>
        <label className="field">Task title<input className="input" name="title" maxLength={200} /></label>
        <label className="field">Owner <small>optional: Basil can choose at go-ahead</small><select className="input" name="assigned_to" defaultValue="">
          <option value="">Decide later</option>{people.map((p) => <option key={p.id} value={p.id}>{p.full_name}{p.is_on_leave ? " (on leave)" : ""}</option>)}</select></label>
        <label className="field">Due (IST)<input className="input" type="datetime-local" name="due_at" defaultValue={`${istDate(new Date(Date.now() + 86_400_000))}T17:30`} /></label>
        {user.approval_tier >= 2 && <>
          <label className="field">Priority<select className="input" name="priority"><option value="">Unprioritised</option>{PRIORITIES.map((p) => <option key={p}>{p}</option>)}</select></label>
          <label className="field">Reason for priority<input className="input" name="reason" /></label>
        </>}
      </div>
      <label className="field">Brief <small>what needs doing, for whom, and anything to avoid</small><textarea className="input" name="instructions" rows={4} /></label>
      <label className="check"><input type="checkbox" name="spot_check_flag" /> Flag for Basil&apos;s spot-check (launch, ad or other high-impact work)</label>
      {!meetingId && <RepeatFields canPreApprove={user.can_scope_approve} />}
      <p className="muted">{user.can_scope_approve || user.can_override ? "You can give the go-ahead, so it starts straight away." : "It goes to Basil for the go-ahead (Gate 1) before work starts."}</p>
      <div><Submit>Create task</Submit></div>
    </Form>
  );
}
