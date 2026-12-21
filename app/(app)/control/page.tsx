import Link from "next/link";
import { Avatar } from "@/components/avatar";
import { FinishedCard, WeekCard } from "@/components/dashboard";
import { Elapsed } from "@/components/form";
import { Icon } from "@/components/icon";
import { Empty, Head, Section, TaskList } from "@/components/ui";
import { QuickApprove } from "@/components/quick-approve";
import { branchScope, requireUser } from "@/lib/auth";
import { DAILY_CAP, DAILY_PLAN } from "@/lib/config";
import { q } from "@/lib/db";
import { approvalQueue, controlKpis, finishedByDay, leadLoad, listTasks, liveShoots, weekPlan, workload } from "@/lib/queries";
import { fmtDate, fmtDateTime, greeting, istDate } from "@/lib/time";

function Kpi({ n, label, href, icon, hot }: { n: number; label: string; href: string; icon: string; hot?: boolean }) {
  return <Link href={href} className={`kpi ${n ? (hot ? "hot" : "") : "zero"}`}><span className="tile"><Icon name={icon} /></span><b className="tnum">{n}</b>{label}</Link>;
}

export default async function Control() {
  const u = await requireUser(2);
  const { scope } = await branchScope(u);
  const [k, queue, tasks, focus, team, shoots, load, meetings, requests, week, finished] = await Promise.all([
    controlKpis(q, scope), approvalQueue(q, u.approval_tier, scope), listTasks(q, scope, { status: "open" }),
    q(`SELECT id, title, assigned_to FROM tasks WHERE focus_date=$2 AND ($1::int[] IS NULL OR branch_id=ANY($1)) ORDER BY id`, [scope, istDate()]), workload(q, scope), liveShoots(q, scope), leadLoad(q),
    q(`SELECT m.*, b.name AS branch FROM meetings m JOIN branches b ON b.id=m.branch_id WHERE ($1::int[] IS NULL OR m.branch_id=ANY($1)) ORDER BY m.planned_at DESC LIMIT 6`, [scope]),
    q(`SELECT n.* FROM notifications n WHERE n.user_id=$1 AND n.trigger_type='PriorityRequest' AND NOT n.is_read ORDER BY n.id DESC`, [u.id]),
    weekPlan(q, scope, null), finishedByDay(q, scope),
  ]);
  const urgent = tasks.filter((t) => ["Critical", "High"].includes(t.priority) && t.status !== "locked");
  const most = Math.max(1, ...team.map((m) => m.open));

  return (
    <>
      <Head title={`${greeting()}, ${u.full_name}`} sub={`Control Tower · ${fmtDate(new Date())}`}>
        <Link href="/projects/new" className="btn btn-primary">New project</Link>
        <Link href="/tasks#new" className="btn btn-quiet">New task</Link>
      </Head>
      <div className="kpis">
        <Kpi n={k.tier2} icon="approvals" label="Waiting for Basil" href="/approvals" />
        <Kpi n={k.sla} icon="today" label="Waiting over 24 h" href="/approvals" hot />
        <Kpi n={k.overdue} icon="alert" label="Overdue tasks" href="/tasks?show=overdue" hot />
        <Kpi n={k.proof} icon="brief" label="Missing proof" href="/tasks?show=proof" />
        <Kpi n={k.dropoff} icon="market" label="Drop-off alerts" href="/market" />
        <Kpi n={k.leave} icon="team" label="On leave" href="/team" />
        <Kpi n={k.shoots} icon="shoots" label="On shoot now" href="/shoots" />
      </div>
      {shoots.map((s) => (
        <div key={s.id} className="live"><strong><Elapsed since={s.start_at.toISOString()} /></strong><span>{s.shooter} is on shoot at {s.branch}. <Link href={`/tasks/${s.task_id}`}>{s.title}</Link></span></div>
      ))}
      <div className="cols">
        <div>
          <Section title="Approvals" count={queue.length}>
            {queue.length ? queue.map((t) => <QuickApprove key={t.id} task={t} user={u} />) : <Empty>Nothing is waiting for approval.</Empty>}
          </Section>
          <Section title="Critical and high priority" count={urgent.length}>
            <TaskList tasks={urgent} empty="No open Critical or High tasks." />
          </Section>
          <Section title="Team workload">
            <div className="table-wrap">
              <table>
                <thead><tr><th>Person</th><th>Open tasks</th><th className="num">Overdue</th><th className="num">Critical / High</th><th>Today</th></tr></thead>
                <tbody>
                  {team.map((m) => {
                    const lead = load.find((l) => l.id === m.id);
                    return (
                      <tr key={m.id}>
                        <td data-label="Person"><Link href={`/team/${m.id}`} className="title"><Avatar name={m.full_name} />{m.full_name}</Link></td>
                        <td data-label="Open tasks"><div className="flex items-center gap-2"><span className="tnum w-5">{m.open}</span><div className="meter grow"><i style={{ width: `${(m.open / most) * 100}%` }} /></div></div></td>
                        <td data-label="Overdue" className={`num ${m.overdue ? "late" : ""}`}>{m.overdue}</td>
                        <td data-label="Critical / High" className="num">{m.urgent}</td>
                        <td data-label="Today">
                          {m.on_shoot && <><span className="chip s-in_progress">On shoot</span> </>}{m.is_on_leave && <><span className="chip s-pending_approval">On leave</span> </>}
                          {lead && <span className={lead.load > DAILY_CAP ? "late" : ""}>{lead.load} of {DAILY_CAP} approvals and meetings</span>}
                          {DAILY_PLAN[m.role] && `${m.slots} of 4 slots done`}
                          {focus.filter((t) => t.assigned_to === m.id).map((t) => <div key={t.id}><span className="focus">Top Focus</span> <Link href={`/tasks/${t.id}`}>{t.title}</Link></div>)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Section>
        </div>
        <div>
          {requests.length > 0 && (
            <Section title="Priority requests" count={requests.length}>
              {requests.map((r) => <p key={r.id} className="mb-2"><Link href={r.link}>{r.message}</Link></p>)}
            </Section>
          )}
          <WeekCard plan={week} />
          <FinishedCard data={finished} />
          <Section title="Meeting log" dark>
            {meetings.length ? meetings.map((m) => (
              <p key={m.id} className="mb-2"><Link href={`/meetings/${m.id}`} className="title">{m.title}</Link><br />
                <span className="muted">{m.branch}, {fmtDateTime(m.start_at ?? m.planned_at)}{m.duration_mins ? `, ${m.duration_mins} min` : ""}{m.status === "completed" ? "" : ", open"}</span></p>
            )) : <Empty>No meetings yet.</Empty>}
          </Section>
        </div>
      </div>
    </>
  );
}
