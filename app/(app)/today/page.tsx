import Link from "next/link";
import { WeekCard } from "@/components/dashboard";
import { Elapsed, Form, Submit } from "@/components/form";
import { Empty, Head, Section, TaskList } from "@/components/ui";
import { branchScope, requireUser } from "@/lib/auth";
import { DAILY_CAP, DAILY_PLAN } from "@/lib/config";
import { q } from "@/lib/db";
import { gateQueue, leadLoad, mine, myRequests, myTasks, weekPlan } from "@/lib/queries";
import { fmtDate, fmtDateTime, fmtTime, greeting, istDate } from "@/lib/time";

export default async function Today() {
  const u = await requireUser();
  const { scope } = await branchScope(u);
  const plan = DAILY_PLAN[u.role];
  const [tasks, queue, slots, shoots, meetings, load, week, requests] = await Promise.all([
    myTasks(q, u.id, scope),
    gateQueue(q, scope),
    plan ? q(`SELECT * FROM daily_slots WHERE user_id=$1 AND slot_date=$2`, [u.id, istDate()]) : [],
    q(`SELECT s.*, t.title, b.name AS branch FROM shoot_logs s JOIN tasks t ON t.id=s.task_id JOIN branches b ON b.id=s.branch_id
       WHERE s.shooter_id=$1 AND s.status<>'completed' ORDER BY s.status, s.planned_at`, [u.id]),
    q(`SELECT m.*, b.name AS branch FROM meetings m JOIN branches b ON b.id=m.branch_id
       WHERE m.status='scheduled' AND ($1=m.organizer_id OR $1=ANY(m.attendee_ids)) ORDER BY m.planned_at LIMIT 10`, [u.id]),
    u.can_creative_approve ? leadLoad(q) : [],
    weekPlan(q, scope, u.id), myRequests(q, u.id),
  ]);
  const live = shoots.find((s) => s.status === "in_field");
  const myQueue = mine(queue, u);
  const myLoad = load.find((l) => l.id === u.id)?.load ?? 0;

  return (
    <>
      <Head title={`${greeting()}, ${u.full_name}`} sub={`${fmtDate(new Date())} · ${u.role_title}`}>
        <Link href="/tasks/new" className="btn btn-primary">New task</Link>
        <Form op="toggleLeave" className="row">
          {u.is_on_leave && <span className="chip s-pending_approval">On leave</span>}
          <Submit kind="quiet">{u.is_on_leave ? "I'm back" : "Mark me on leave"}</Submit>
        </Form>
      </Head>
      {live && (
        <div className="live">
          <strong><Elapsed since={live.start_at.toISOString()} /></strong>
          <span className="grow">On shoot at {live.branch}. <Link href={`/tasks/${live.task_id}`}>{live.title}</Link></span>
          <Form op="stopShoot" hidden={{ task_id: live.task_id }} className=""><Submit kind="quiet">Stop timer</Submit></Form>
        </div>
      )}
      {myLoad > DAILY_CAP && <p className="error mb-5">You have {myLoad} Creative QA items and meetings today, over the cap of {DAILY_CAP}. Basil has been told.</p>}

      <div className="cols">
        <div>
          {(myQueue.length > 0 || u.can_scope_approve || u.can_creative_approve) && (
            <Section title="Waiting for your decision" count={myQueue.length}>
              <TaskList tasks={myQueue} empty="Nothing is waiting for you." />
              {myQueue.length > 0 && <p className="split"><Link href="/approvals">Open approvals</Link></p>}
            </Section>
          )}
          <Section title="Your tasks" count={tasks.length}>
            <TaskList tasks={tasks} showOwner={false} showSkill={u.role === "allrounder"} empty="No open tasks. New ones appear here as soon as the step before yours is finished." />
          </Section>
          {requests.length > 0 && (
            <Section title="Your requests at Gate 1" count={requests.length}>
              <TaskList tasks={requests} empty="" />
            </Section>
          )}
        </div>
        <div>
          <WeekCard plan={week} />
          {plan && (
            <Section title="Daily checklist" count={slots.length}>
              <ol className="stack">
                {plan.map((p, i) => {
                  const done = slots.find((s) => s.slot === i + 1);
                  return (
                    <li key={p.title}>
                      <details open={!done && slots.length === i}>
                        <summary><b>{p.title}</b> <span className="muted">{done ? `done ${fmtTime(done.done_at)}` : p.time}</span></summary>
                        <Form op="saveSlot" hidden={{ slot: i + 1 }}>
                          <label className="block"><span className="muted">{p.detail}</span>
                            <textarea className="input mt-1" name="note" rows={3} defaultValue={done?.note} placeholder={p.noteRequired ? "What you found" : "Notes (optional)"} />
                          </label>
                          <div><Submit kind={done ? "quiet" : "primary"}>{done ? "Update note" : "Mark done"}</Submit></div>
                        </Form>
                      </details>
                    </li>
                  );
                })}
              </ol>
              {u.role === "analyst" && <p className="split"><Link href="/market">Log a finding</Link></p>}
            </Section>
          )}
          {(u.role === "video" || shoots.length > 0) && (
            <Section title="Your shoots">
              {shoots.length ? shoots.map((s) => (
                <p key={s.id}><Link href={`/tasks/${s.task_id}`} className="title">{s.title}</Link><br /><span className="muted">{s.branch}, {fmtDateTime(s.planned_at)}</span></p>
              )) : <Empty>No shoots scheduled.</Empty>}
            </Section>
          )}
          {(u.approval_tier > 0 || meetings.length > 0) && (
            <Section title="Your meetings" dark>
              {meetings.length ? meetings.map((m) => (
                <p key={m.id} className="mb-2"><Link href={`/meetings/${m.id}`} className="title">{m.title}</Link><br /><span className="muted">{m.branch}, {fmtDateTime(m.planned_at)}</span></p>
              )) : <Empty>No open meetings.</Empty>}
              {u.approval_tier > 0 && <p className="split"><Link href="/meetings#new">Schedule a meeting</Link></p>}
            </Section>
          )}
        </div>
      </div>
    </>
  );
}
