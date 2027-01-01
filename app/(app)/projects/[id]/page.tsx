import Link from "next/link";
import { notFound } from "next/navigation";
import { Form, Submit } from "@/components/form";
import { Head, History, Pipeline, Section, Status, TaskList } from "@/components/ui";
import { requireUser } from "@/lib/auth";
import { LANGS, WORKFLOWS } from "@/lib/config";
import { q } from "@/lib/db";
import { history, listTasks } from "@/lib/queries";
import { canSeeBranch } from "@/lib/services";
import { fmtDate } from "@/lib/time";

export default async function Project({ params }: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  const id = Number((await params).id) || 0;
  const [p] = await q(
    `SELECT p.*, b.name AS branch, b.vault_url, u.full_name AS creator FROM projects p JOIN branches b ON b.id=p.branch_id JOIN users u ON u.id=p.created_by WHERE p.id=$1`, [id]);
  if (!p || !canSeeBranch(u, p.branch_id)) notFound();
  const [list, events] = await Promise.all([listTasks(q, null, { project: id }), history(q, "project", id)]);
  const steps = list.toSorted((a, b) => a.step_order - b.step_order || a.id - b.id);
  const done = steps.filter((s) => s.status === "completed").length;
  const scope = steps.find((s) => s.stage_type === "scope");
  return (
    <>
      <Head title={p.name}><Status value={p.status === "completed" ? "completed" : "in_progress"} /></Head>
      <Section title={`${WORKFLOWS[p.workflow_type].name}: ${done} of ${steps.length} steps done`}><Pipeline steps={steps} /></Section>
      <div className="cols">
        <div>
          <Section title="Deliverables"><TaskList tasks={steps} empty="" inProject /></Section>
          <Section title="History"><History events={events} /></Section>
        </div>
        <Section title="Brief">
          <dl className="kv">
            <div><dt>Branch</dt><dd><Link href={`/branches/${p.branch_id}`}>{p.branch}</Link></dd></div>
            <div><dt>Goal</dt><dd className="pre">{p.goal}</dd></div>
            {p.offer && <div><dt>Offer</dt><dd className="pre">{p.offer}</dd></div>}
            <div><dt>Brief</dt><dd className="pre">{p.brief_text}</dd></div>
            {p.insight && <div><dt>Market insight</dt><dd className="pre">{p.insight}</dd></div>}
            <div><dt>Language</dt><dd>{LANGS[p.language as keyof typeof LANGS]}</dd></div>
            <div><dt>Meta Ads</dt><dd>{p.requires_meta_ad ? "Yes" : "No"}</dd></div>
            <div><dt>Source</dt><dd>{p.source_tag}</dd></div>
            <div><dt>Go-ahead (Gate 1)</dt><dd>{scope ? <Link href={`/tasks/${scope.id}`}>{scope.status === "completed" ? `Given${scope.is_auto_go_ahead ? " (Auto-Go-Ahead)" : ""}` : scope.status === "rejected" ? "Not approved" : "Waiting for Basil"}</Link> : "Before v5.2"}</dd></div>
            <div><dt>Creative sign-off</dt><dd>Shehshadi (Gate 2 Creative QA)</dd></div>
            {steps.some((s) => s.spot_check_flag) && <div><dt>Spot-check</dt><dd>Flagged for Basil</dd></div>}
            <div><dt>Dates</dt><dd>{fmtDate(p.start_date)} to {fmtDate(p.end_date)}</dd></div>
            <div><dt>Created by</dt><dd>{p.creator}</dd></div>
          </dl>
          {(u.approval_tier >= 1 || p.created_by === u.id) && p.status === "active" && (
            <details className="split"><summary><b>Edit brief</b></summary>
              <Form op="editBrief" hidden={{ project_id: p.id }} className="stack mt-3">
                <p className="muted">Everyone with an open step will be told to check their work.</p>
                <label className="field">Project name<input className="input" name="name" defaultValue={p.name} /></label>
                <label className="field">Goal<input className="input" name="goal" defaultValue={p.goal} /></label>
                <label className="field">Offer<input className="input" name="offer" defaultValue={p.offer} /></label>
                <label className="field">Brief<textarea className="input" name="brief_text" rows={5} defaultValue={p.brief_text} /></label>
                <label className="field">Market insight<textarea className="input" name="insight" rows={3} defaultValue={p.insight} /></label>
                <div><Submit>Save brief</Submit></div>
              </Form>
            </details>
          )}
        </Section>
      </div>
    </>
  );
}
