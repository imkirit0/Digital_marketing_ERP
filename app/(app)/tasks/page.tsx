import Link from "next/link";
import { Avatar } from "@/components/avatar";
import { Icon } from "@/components/icon";
import { Head, Priority, Section, Status, TaskList, TaskName } from "@/components/ui";
import { activeUsers, branchScope, requireUser } from "@/lib/auth";
import { PRIORITIES, STATUS } from "@/lib/config";
import { q } from "@/lib/db";
import { listTasks, type TaskFilter } from "@/lib/queries";
import { fmtDateTime } from "@/lib/time";

type Params = TaskFilter & { person?: string; view?: string };
export default async function Tasks({ searchParams }: { searchParams: Promise<Params> }) {
  const u = await requireUser(1);
  const f = await searchParams;
  const { scope } = await branchScope(u);
  const board = f.view === "board";
  const [rows, people] = await Promise.all([
    listTasks(q, scope, { status: f.status || (board ? "recent" : "open"), priority: f.priority, show: ["overdue", "proof"].includes(f.show ?? "") ? f.show : "", owner: Number(f.person) || null }), activeUsers(),
  ]);
  const tasks = rows.filter((t) => !["approval", "scope"].includes(t.stage_type)); // gate steps only mirror other work
  const heading = f.show === "overdue" ? "Overdue tasks" : f.show === "proof" ? "Publishing tasks missing proof" : "All tasks";
  return (
    <>
      <Head title={heading}>
        <Link href="/tasks/new" className="btn btn-primary">New task</Link>
        <Link href={board ? "/tasks" : "/tasks?view=board"} className="btn btn-quiet">{board ? "Show as list" : "Show as board"}</Link>
      </Head>
      <form className="row mb-5 items-end">
        {f.show && <input type="hidden" name="show" value={f.show} />}
        {board && <input type="hidden" name="view" value="board" />}
        <label className="field">Person<select name="person" className="input" defaultValue={f.person}><option value="">Everyone</option>{people.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}</select></label>
        <label className="field">Priority<select name="priority" className="input" defaultValue={f.priority}><option value="">Any</option>{PRIORITIES.map((p) => <option key={p}>{p}</option>)}<option value="None">Unprioritised</option></select></label>
        <label className="field">Status<select name="status" className="input" defaultValue={f.status}><option value="">{board ? "Any" : "Not completed"}</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <button className="btn btn-quiet">Filter</button>
      </form>
      {board ? (
        <div className="board">
          {Object.keys(STATUS).map((k) => {
            const list = tasks.filter((t) => t.status === k);
            return (
              <section key={k}><h2><Status value={k} /><span className="count">{list.length}{k === "completed" && !f.status && " in the last 30 days"}</span></h2>
                {list.slice(0, 50).map((t) => (
                  <Link key={t.id} href={`/tasks/${t.id}`} className="card">
                    <b><Icon name={t.stage_type} /> <TaskName task={t} /></b>
                    <span className="meta"><span>{t.branch}</span><span className={t.overdue ? "late" : ""}>{fmtDateTime(t.due_at)}</span></span>
                    <span className="foot"><Priority value={t.priority} /><span>{t.owner ?? "No owner"} {t.owner && <Avatar name={t.owner} />}</span></span>
                  </Link>
                ))}
              </section>
            );
          })}
        </div>
      ) : <Section title="Tasks" count={tasks.length}><TaskList tasks={tasks} empty="No tasks match these filters." /></Section>}

    </>
  );
}
