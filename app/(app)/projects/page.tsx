import Link from "next/link";
import { Empty, Head, Section } from "@/components/ui";
import { branchScope, requireUser } from "@/lib/auth";
import { WORKFLOWS } from "@/lib/config";
import { q } from "@/lib/db";
import { fmtDate } from "@/lib/time";

export default async function Projects({ searchParams }: { searchParams: Promise<{ type?: string; status?: string; from?: string; to?: string }> }) {
  const u = await requireUser();
  const { scope } = await branchScope(u);
  const f = await searchParams;
  const day = (s?: string) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null);
  const status = f.status ?? "active";
  const rows = await q(
    `SELECT p.*, b.name AS branch, u.full_name AS creator, (count(t.id))::int AS total, (count(t.id) FILTER (WHERE t.status='completed'))::int AS done
     FROM projects p JOIN branches b ON b.id=p.branch_id JOIN users u ON u.id=p.created_by JOIN tasks t ON t.project_id=p.id AND t.stage_type<>'parent'
     WHERE ($1::int[] IS NULL OR p.branch_id=ANY($1)) AND ($2::text IS NULL OR p.workflow_type=$2) AND ($3::text='all' OR p.status=$3)
       AND ($4::text IS NULL OR p.end_date>=$4::text::date) AND ($5::text IS NULL OR p.start_date<=$5::text::date)
     GROUP BY p.id, b.name, u.full_name ORDER BY p.end_date, p.id`, [scope, f.type || null, status, day(f.from), day(f.to)]);
  return (
    <>
      <Head title="Projects">{u.approval_tier >= 1 && <Link href="/projects/new" className="btn btn-primary">New project</Link>}</Head>
      <form className="row mb-5 items-end">
        <label className="field">Workflow<select name="type" className="input" defaultValue={f.type}><option value="">All</option>{Object.entries(WORKFLOWS).map(([k, w]) => <option key={k} value={k}>{w.name}</option>)}</select></label>
        <label className="field">Status<select name="status" className="input" defaultValue={status}><option value="active">Active</option><option value="completed">Completed</option><option value="all">All</option></select></label>
        <label className="field">From<input type="date" name="from" className="input" defaultValue={f.from} /></label>
        <label className="field">To<input type="date" name="to" className="input" defaultValue={f.to} /></label>
        <button className="btn btn-quiet">Filter</button>
      </form>
      <Section title="Results" count={rows.length}>
        {rows.length ? (
          <div className="table-wrap"><table>
            <thead><tr><th>Project</th><th>Workflow</th><th>Branch</th><th>Steps done</th><th>Finish by</th></tr></thead>
            <tbody>{rows.map((p) => (
              <tr key={p.id}><td data-label="Project"><Link href={`/projects/${p.id}`} className="title">{p.name}</Link></td><td data-label="Workflow">{WORKFLOWS[p.workflow_type].name}</td><td data-label="Branch">{p.branch}</td>
                <td data-label="Steps done"><div className="flex items-center gap-2"><span className="whitespace-nowrap tnum">{p.done} of {p.total}</span><div className="meter grow"><i style={{ width: `${(p.done / p.total) * 100}%` }} /></div></div></td><td data-label="Finish by" className="whitespace-nowrap">{fmtDate(p.end_date)}</td></tr>
            ))}</tbody>
          </table></div>
        ) : <Empty>No projects match.{u.approval_tier >= 1 && " Start one with New project: no brief in the app means no work."}</Empty>}
      </Section>
    </>
  );
}
