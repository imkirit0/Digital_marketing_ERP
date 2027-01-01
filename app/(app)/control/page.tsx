import Link from "next/link";
import { Avatar } from "@/components/avatar";
import { FinishedCard, WeekCard } from "@/components/dashboard";
import { Elapsed } from "@/components/form";
import { Icon } from "@/components/icon";
import { Empty, Head, Section, TaskList } from "@/components/ui";
import { GateCard } from "@/components/gate-card";
import { branchScope, requireUser } from "@/lib/auth";
import { DAILY_CAP, DAILY_PLAN } from "@/lib/config";
import { q } from "@/lib/db";
import { autoGoAheads, controlKpis, finishedByDay, gateQueue, leadLoad, listTasks, liveShoots, spotChecks, weekPlan, workload } from "@/lib/queries";
import { fmtDate, fmtDateTime, greeting, istDate } from "@/lib/time";

function Kpi({ n, label, href, icon, hot }: { n: number; label: string; href: string; icon: string; hot?: boolean }) {
  return <Link href={href} className={`kpi ${n ? (hot ? "hot" : "") : "zero"}`}><span className="tile"><Icon name={icon} /></span><b className="tnum">{n}</b>{label}</Link>;
}

export default async function Control() {
  const u = await requireUser(2);
  const { scope } = await branchScope(u);
  const [k, queue, tasks, focus, team, shoots, load, meetings, requests, week, finished, auto, spot] = await Promise.all([
    controlKpis(q, scope), gateQueue(q, scope), listTasks(q, scope, { status: "open" }),
    q(`SELECT id, title, assigned_to FROM tasks WHERE focus_date=$2 AND ($1::int[] IS NULL OR branch_id=ANY($1)) ORDER BY id`, [scope, istDate()]), workload(q, scope), liveShoots(q, scope), leadLoad(q),
    q(`SELECT m.*, b.name AS branch FROM meetings m JOIN branches b ON b.id=m.branch_id WHERE ($1::int[] IS NULL OR m.branch_id=ANY($1)) ORDER BY m.planned_at DESC LIMIT 6`, [scope]),
    q(`SELECT n.* FROM notifications n WHERE n.user_id=$1 AND n.trigger_type='PriorityRequest' AND NOT n.is_read ORDER BY n.id DESC`, [u.id]),
    weekPlan(q, scope, null), finishedByDay(q, scope), autoGoAheads(q, scope), spotChecks(q, scope),
  ]);
  const gate1 = queue.filter((t) => t.gate === "scope"), gate2 = queue.filter((t) => t.gate === "creative");
  const forwarded = gate2.filter((t) => t.forwarded_to.includes(u.id));
  const urgent = tasks.filter((t) => ["Critical", "High"].includes(t.priority) && t.status !== "locked");
  const most = Math.max(1, ...team.map((m) => m.open));

  return (
    <>
      <Head title={`${greeting()}, ${u.full_name}`} sub={`Control Tower · ${fmtDate(new Date())}`}>
        <Link href="/projects/new" className="btn btn-primary">New project</Link>
        <Link href="/tasks/new" className="btn btn-quiet">New task</Link>
      </Head>
      <div className="kpis">
        <Kpi n={k.scope} icon="approvals" label="Awaiting go-ahead" href="/approvals" />
        <Kpi n={k.creative} icon="design" label="In Creative QA" href="/approvals" />
        <Kpi n={k.sla} icon="today" label="Waiting over 24 h" href="/approvals" hot />
        <Kpi n={k.overdue} icon="alert" label="Overdue tasks" href="/tasks?show=overdue" hot />
        <Kpi n={k.proof} icon="brief" label="Missing proof" href="/tasks?show=proof" />
        <Kpi n={k.dropoff} icon="market" label="Drop-off alerts" href="/market" />
        <Kpi n={k.leave} icon="team" label="On leave" href="/team" />
        <Kpi n={k.shoots} icon="shoots" label="On shoot now" href="/shoots" />
        <Kpi n={k.spot} icon="alert" label="Spot-check flagged" href="#spot" />
        <Kpi n={k.auto} icon="routines" label="Auto-Go-Ahead (7 days)" href="#auto" />
      </div>
      {shoots.map((s) => (
        <div key={s.id} className="live"><strong><Elapsed since={s.start_at.toISOString()} /></strong><span>{s.shooter} is on shoot at {s.branch}. <Link href={`/tasks/${s.task_id}`}>{s.title}</Link></span></div>
      ))}
      <div className="cols">
        <div>
          {forwarded.length > 0 && (
            <Section title="Forwarded to you" count={forwarded.length}>{forwarded.map((t) => <GateCard key={t.id} task={t} user={u} />)}</Section>
          )}
          <Section title={u.can_scope_approve ? "Awaiting your go-ahead (Gate 1)" : "Awaiting go-ahead (Gate 1)"} count={gate1.length}>
            {gate1.length ? gate1.map((t) => <GateCard key={t.id} task={t} user={u} />) : <Empty>Nothing is waiting for the go-ahead.</Empty>}
          </Section>
          <Section title="Pending with Shehshadi (Gate 2)" count={gate2.length - forwarded.length}>
            {gate2.length - forwarded.length ? gate2.filter((t) => !forwarded.includes(t)).map((t) => <GateCard key={t.id} task={t} user={u} />) : <Empty>Nothing is in Creative QA.</Empty>}
          </Section>
          <Section title="Flagged for your spot-check" count={spot.length} id="spot">
            <p className="muted mb-3">High-impact work the team flagged for you. It doesn&apos;t block anything; Creative QA stays with Shehshadi.</p>
            <TaskList tasks={spot} empty="Nothing is flagged." />
          </Section>
          <Section title="Auto-Go-Ahead, last 14 days" count={auto.length} id="auto">
            <p className="muted mb-3">Runs of routines you pre-approved. They skipped the Gate 1 wait; Creative QA still applies. <Link href="/routines">Manage routines</Link></p>
            <TaskList tasks={auto} empty="No routine ran through Auto-Go-Ahead." />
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
                          {lead && <span className={lead.load > DAILY_CAP ? "late" : ""}>{lead.load} of {DAILY_CAP} Creative QA items and meetings</span>}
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
