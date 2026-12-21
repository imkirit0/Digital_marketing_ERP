import Link from "next/link";
import { Elapsed } from "@/components/form";
import { Empty, Head, Section, TaskList } from "@/components/ui";
import { branchScope, requireUser } from "@/lib/auth";
import { q } from "@/lib/db";
import { liveShoots, listTasks } from "@/lib/queries";
import { fmtDate, fmtTime, istDate } from "@/lib/time";

export default async function Shoots() {
  const u = await requireUser();
  const { scope } = await branchScope(u);
  const [live, shoots, video] = await Promise.all([
    liveShoots(q, scope),
    q(`SELECT s.*, t.title, b.name AS branch, u.full_name AS shooter FROM shoot_logs s JOIN tasks t ON t.id=s.task_id JOIN branches b ON b.id=s.branch_id JOIN users u ON u.id=s.shooter_id
       WHERE ($1::int[] IS NULL OR s.branch_id=ANY($1)) ORDER BY coalesce(s.start_at, s.planned_at) DESC LIMIT 200`, [scope]),
    listTasks(q, scope, { workflow: "video", status: "open" }),
  ]);
  const board = video.filter((t) => ["shoot", "edit"].includes(t.stage_type) && (u.approval_tier > 0 || t.assigned_to === u.id));
  const days = Object.entries(Object.groupBy(shoots.filter((s) => s.status === "scheduled").reverse(), (s) => istDate(s.planned_at)));
  const past = shoots.filter((s) => s.status === "completed");
  return (
    <>
      <Head title="Shoots" />
      {live.map((s) => <div key={s.id} className="live"><strong><Elapsed since={s.start_at.toISOString()} /></strong><span>{s.shooter} at {s.branch}. <Link href={`/tasks/${s.task_id}`}>{s.title}</Link></span></div>)}
      <div className="cols">
        <div>
          <Section title="Shoots and edits to finish" count={board.length}><TaskList tasks={board} empty="No shoots or edits open." /></Section>
          <Section title="Completed shoots" count={past.length}>
            {past.length ? <div className="table-wrap"><table>
              <thead><tr><th>Date</th><th>Shoot</th><th>Branch</th><th>Shooter</th><th className="num">Planned</th><th className="num">Actual</th><th>Over plan</th></tr></thead>
              <tbody>{past.map((s) => <tr key={s.id}><td data-label="Date" className="whitespace-nowrap">{fmtDate(s.start_at)}</td><td data-label="Shoot"><Link href={`/tasks/${s.task_id}`}>{s.title}</Link></td><td data-label="Branch">{s.branch}</td><td data-label="Shooter">{s.shooter}</td><td data-label="Planned" className="num">{s.planned_mins ?? "–"}</td><td data-label="Actual" className="num">{s.duration_mins} min</td><td data-label="Over plan">{s.overrun_flag && <span className="late">{s.duration_mins - s.planned_mins} min{s.reason && `, ${s.reason}`}</span>}</td></tr>)}</tbody>
            </table></div> : <Empty>No completed shoots yet.</Empty>}
          </Section>
        </div>
        <Section title="Shoot calendar">
          {days.length ? days.map(([d, list]) => (
            <div key={d} className="mb-4"><h3>{fmtDate(d)}</h3>
              {list!.map((s) => <p key={s.id}><span className="tnum">{fmtTime(s.planned_at)}</span> <Link href={`/tasks/${s.task_id}`}>{s.title}</Link><br /><span className="muted">{s.branch}, {s.shooter}, {s.planned_mins} min</span></p>)}</div>
          )) : <Empty>Nothing scheduled. Open a shoot task to plan it.</Empty>}
        </Section>
      </div>
    </>
  );
}
