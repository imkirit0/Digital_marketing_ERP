import Link from "next/link";
import { notFound } from "next/navigation";
import { Form, Submit } from "@/components/form";
import { ApprovalChain, Empty, Head, History, Pipeline, Priority, Section, Status, Value } from "@/components/ui";
import { CreativePreview, CreativeWork, CopyWork, NoteWork, ProofWork, ShootWork } from "@/components/task-work";
import { activeUsers, requireUser } from "@/lib/auth";
import { COPY_FIELDS, CREATIVE, LANGS, OPEN, PRIORITIES, PUBLISHING, REASON_TAGS, WORKFLOWS } from "@/lib/config";
import { q } from "@/lib/db";
import { getTask, history, listTasks } from "@/lib/queries";
import { canSeeBranch, canWorkOn } from "@/lib/services";
import { fmtDateTime, istDate, istInput } from "@/lib/time";

export default async function Task({ params }: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  const id = Number((await params).id) || 0;
  const t = await getTask(q, id);
  if (!t || t.stage_type === "parent" || !canSeeBranch(u, t.branch_id)) notFound();
  const [[p], siblings, versions, approvals, [shoot], [meeting], findings, assets, events, people] = await Promise.all([
    q(`SELECT * FROM projects WHERE id=$1`, [t.project_id]),
    t.project_id ? listTasks(q, null, { project: t.project_id }) : [],
    q(`SELECT v.*, u.full_name AS uploader FROM creative_versions v JOIN users u ON u.id=v.uploader_id JOIN tasks t ON t.id=v.task_id
       WHERE v.task_id=$1 OR ($2::int IS NOT NULL AND t.project_id=$2) ORDER BY v.version_no DESC`, [id, t.project_id]),
    q(`SELECT a.*, u.full_name AS approver, x.full_name AS bypasser FROM approvals a LEFT JOIN users u ON u.id=a.approver_id LEFT JOIN users x ON x.id=a.auto_bypassed_by
       JOIN tasks t ON t.id=a.task_id WHERE a.task_id=$1 OR t.project_id=$2 ORDER BY a.id`, [id, t.project_id]),
    q(`SELECT s.* FROM shoot_logs s JOIN tasks t ON t.id=s.task_id WHERE t.id=$1 OR ($2::int IS NOT NULL AND t.project_id=$2)`, [id, t.project_id]),
    q(`SELECT id, title FROM meetings WHERE task_id=$1 OR id=$2`, [id, t.meeting_id]),
    q(`SELECT * FROM market_audits WHERE task_id=$1 OR id=$2 ORDER BY id`, [id, t.audit_id]),
    q(`SELECT a.*, b.vault_url FROM branch_assets a JOIN branches b ON b.id=a.branch_id WHERE a.branch_id=$1 ORDER BY kind`, [t.branch_id]),
    history(q, "task", id), activeUsers(),
  ]);
  const mine = canWorkOn(u, t), workable = mine && OPEN.includes(t.status) && !!t.assigned_to;
  const copyTask = siblings.find((s) => s.stage_type === "copy");
  const creative = CREATIVE.includes(t.stage_type) ? t : siblings.find((s) => CREATIVE.includes(s.stage_type));
  const isCreative = CREATIVE.includes(t.stage_type);
  const latest = versions[0];
  const reviewing = isCreative && t.status === "pending_approval" && u.approval_tier >= t.approval_tier && !!latest;
  const skipping = reviewing && t.approval_tier < u.approval_tier;
  const showCopy = copyTask && copyTask.id !== t.id && Object.values(copyTask.copy).some(Boolean) && copyTask.status === "completed";
  const lastNo = approvals.filter((a) => a.task_id === creative?.id && ["Changes requested", "Revoked"].includes(a.decision)).at(-1);
  const eligible = people.filter((x) => x.id !== t.assigned_to && (!x.branch_ids || x.branch_ids.includes(t.branch_id)));

  return (
    <>
      <Head title={t.title}><Priority value={t.priority} /><Status value={t.status} /></Head>
      {siblings.length > 0 && <div className="mb-5"><Pipeline steps={siblings} current={t.id} /></div>}
      {t.status === "locked" && <p className="section">Locked until &ldquo;{t.waiting_for}&rdquo; is finished. It will unlock by itself and {t.owner ?? "the owner"} will get an alert.</p>}
      {t.status === "blocked" && (
        <div className="section"><b className="late">Blocked: {t.blocked_reason}</b>
          {mine && <Form op="unblockTask" hidden={{ task_id: id }} className="mt-3"><Submit>Resume task</Submit></Form>}</div>
      )}
      {t.status === "changes_requested" && lastNo && (
        <div className="section"><b>Changes requested by {lastNo.approver}{lastNo.reason_tag && ` (${lastNo.reason_tag})`}</b><p className="pre">{lastNo.note}</p></div>
      )}

      <div className="cols">
        <div>
          {reviewing && (
            <Section title={`Review ${latest.label}`}>
              <CreativePreview links={latest.links} />
              {latest.note && <p className="my-3">{latest.uploader}: {latest.note}</p>}
              <Form op="approve" hidden={{ task_id: id, version_id: latest.id }} className="stack split">
                {t.approval_tier === 1 && t.tamil_self_written && <label className="check"><input type="checkbox" name="tamil_checked" /> I checked the self-written Tamil copy</label>}
                {skipping && <label className="field">Reason for skipping lower tiers<input className="input" name="override_reason" defaultValue="Fast-track sign-off" /></label>}
                <div><Submit>{skipping ? "Approve and skip lower tiers" : "Approve"}</Submit></div>
              </Form>
              <Form op="requestChanges" hidden={{ task_id: id, version_id: latest.id }} className="stack split">
                <fieldset><legend>Or send it back</legend>
                  <div className="row">{REASON_TAGS.map((r) => <label key={r} className="check"><input type="radio" name="reason_tag" value={r} /> {r}</label>)}</div>
                </fieldset>
                <label className="field">What needs to change?<textarea className="input" name="note" rows={3} /></label>
                <p className="muted">Copy goes back to the writer first. Everything else goes to {t.owner}.</p>
                <div><Submit kind="danger">Request changes</Submit></div>
              </Form>
            </Section>
          )}
          {isCreative && t.status === "pending_approval" && !reviewing && <Section title="With approvers">{latest && <CreativePreview links={latest.links} />}</Section>}
          {t.stage_type === "approval" && creative && (
            <Section title="Approval"><p>This step follows the creative. <Link href={`/tasks/${creative.id}`}>Open {creative.title}</Link> to review it.</p></Section>
          )}

          {t.stage_type === "copy" && <Section title={t.title.split(":")[0]}><CopyWork task={t} project={p} editable={workable} /></Section>}
          {isCreative && workable && (
            <Section title="Submit a version"><CreativeWork task={t} project={p} copy={copyTask?.copy ?? {}} next={(latest?.version_no ?? 0) + 1} previous={latest} /></Section>
          )}
          {t.stage_type === "shoot" && t.status !== "locked" && <Section title="Shoot"><ShootWork task={t} shoot={shoot} workable={workable} isShooter={t.assigned_to === u.id} canSchedule={mine || u.approval_tier >= 1} /></Section>}
          {t.stage_type === "note" && t.status !== "locked" && <Section title="Outcome"><NoteWork task={t} editable={workable} auditId={u.approval_tier >= 1 ? t.audit_id : null} /></Section>}
          {t.stage_type === "audit" && t.status !== "locked" && (
            <Section title="Findings" count={findings.length}>
              {findings.map((a) => <p key={a.id} className="mb-2"><b>{a.dropoff}</b> from {a.source_tag}, {a.leads_checked} leads: {a.feedback}</p>)}
              {workable && <div className="row"><Link href={`/market?task=${id}`} className="btn btn-quiet">Log a finding</Link><Form op="completeTask" hidden={{ task_id: id }} className=""><Submit>Finish audit</Submit></Form></div>}
            </Section>
          )}
          {t.stage_type === "meeting" && t.status !== "locked" && (
            <Section title="Meeting">
              {meeting ? <Link href={`/meetings/${meeting.id}`} className="btn btn-primary">Open meeting and minutes</Link>
                : workable && <Link href={`/meetings?task=${id}#new`} className="btn btn-primary">Schedule the meeting</Link>}
              <p className="muted mt-3">This task completes when the meeting is closed with its minutes.</p>
            </Section>
          )}
          {PUBLISHING.includes(t.stage_type) && t.status !== "locked" && <Section title="Proof"><ProofWork task={t} editable={workable} canCorrect={u.approval_tier >= 2 && t.status === "completed"} /></Section>}

          {creative && versions.length > 0 && !(["copy", "shoot"].includes(t.stage_type)) && (
            <Section title="Versions and sign-off">
              {versions.filter((v) => v.task_id === creative.id).map((v) => (
                <div key={v.id} className="mb-5 stack">
                  <p><b>{v.label}</b> <span className="muted">by {v.uploader}, {fmtDateTime(v.submitted_at)}</span></p>
                  <ApprovalChain task={v.id === latest.id ? creative : {}} version={v} approvals={approvals} finalTier={p.needs_final_signoff ? 3 : 2} />
                  {approvals.filter((a) => a.version_id === v.id && a.note).map((a) => <p key={a.id} className="muted">{a.approver ?? a.bypasser}: {a.reason_tag && <b>{a.reason_tag}. </b>}{a.note}</p>)}
                  <p className="row">{Object.entries(v.links as Record<string, string>).map(([k, url]) => <a key={k} href={url} target="_blank" rel="noreferrer">{k}</a>)}</p>
                </div>
              ))}
              {isCreative && t.status === "completed" && u.approval_tier >= 2 && p.status === "active" && (
                <details><summary><b>Reopen this creative</b></summary>
                  <Form op="reopenCreative" hidden={{ task_id: id }} className="stack mt-3"><p className="muted">This cancels the approval and locks publishing until a new version is approved.</p>
                    <label className="field">Reason<input className="input" name="reason" /></label><div><Submit kind="danger">Reopen creative</Submit></div></Form>
                </details>
              )}
            </Section>
          )}

          {showCopy && (
            <Section title="Copy to use">
              <dl className="kv">{Object.entries(COPY_FIELDS).filter(([k]) => copyTask.copy[k]).map(([k, label]) => <div key={k}><dt>{label}</dt><dd className="pre">{copyTask.copy[k]}</dd></div>)}</dl>
            </Section>
          )}
          {creative?.tamil_copy && (
            <Section title="Tamil copy on the poster">{creative.tamil_self_written && <p className="mb-2"><span className="focus">Tamil copy self-written</span></p>}<p className="pre text-lg" lang="ta">{creative.tamil_copy}</p></Section>
          )}
          <Section title="History"><History events={events} /></Section>
        </div>

        <div>
          <Section title="Details">
            {t.instructions && <p className="pre mb-3">{t.instructions}</p>}
            <dl className="kv">
              <div><dt>Owner</dt><dd>{t.owner ?? "No owner yet"}{t.owner_on_leave && " (on leave)"}</dd></div>
              <div><dt>Due</dt><dd className={t.overdue ? "late" : ""}>{fmtDateTime(t.due_at)}</dd></div>
              <div><dt>Branch</dt><dd><Link href={`/branches/${t.branch_id}`}>{t.branch}</Link></dd></div>
              {t.revision_count > 0 && <div><dt>Revisions</dt><dd>{t.revision_count}</dd></div>}
              {p && <div><dt>Project</dt><dd><Link href={`/projects/${p.id}`}>{p.name}</Link>, {WORKFLOWS[p.workflow_type].name}</dd></div>}
              {t.meeting_id && meeting && <div><dt>From meeting</dt><dd><Link href={`/meetings/${meeting.id}`}>{meeting.title}</Link></dd></div>}
            </dl>
            {workable && t.status === "ready" && t.stage_type !== "shoot" && <Form op="startTask" hidden={{ task_id: id }} className="mt-3"><Submit kind="quiet">Start task</Submit></Form>}
            {workable && (
              <details className="split"><summary>I&apos;m blocked</summary>
                <Form op="blockTask" hidden={{ task_id: id }} className="stack mt-2"><label className="field">What is blocking you?<input className="input" name="reason" /></label><div><Submit kind="quiet">Tell Basil</Submit></div></Form>
              </details>
            )}
          </Section>
          {p && (
            <Section title="Brief">
              <dl className="kv">
                <div><dt>Goal</dt><dd className="pre">{p.goal}</dd></div>
                {p.offer && <div><dt>Offer</dt><dd className="pre">{p.offer}</dd></div>}
                <div><dt>Brief</dt><dd className="pre">{p.brief_text}</dd></div>
                {p.insight && <div><dt>Market insight</dt><dd className="pre">{p.insight}</dd></div>}
                <div><dt>Creative language</dt><dd>{LANGS[p.language as keyof typeof LANGS]}</dd></div>
              </dl>
            </Section>
          )}
          <Section title="Branch assets">
            {assets.length ? <dl className="kv">{assets.map((a) => <div key={a.id}><dt>{a.kind}: {a.label}</dt><dd><Value v={a.value} /></dd></div>)}</dl> : <Empty>Nothing in this branch&apos;s vault yet.</Empty>}
            {shoot?.raw_url && <p className="split">Raw footage: <Value v={shoot.raw_url} /></p>}
          </Section>

          {t.stage_type !== "approval" && (
            <Section title={u.approval_tier >= 2 ? "Manage" : "Priority"}>
              {u.approval_tier >= 2 ? (
                <Form key={t.priority} op="setPriority" hidden={{ task_id: id }}>
                  <label className="field">Priority<select className="input" name="priority" defaultValue={t.priority ?? ""}><option value="" disabled>Unprioritised</option>{PRIORITIES.map((x) => <option key={x}>{x}</option>)}</select></label>
                  <label className="field">Reason<input className="input" name="reason" /></label>
                  <div><Submit kind="quiet">Set priority</Submit></div>
                </Form>
              ) : (
                <details><summary>Ask for a different priority</summary>
                  <Form op="requestPriority" hidden={{ task_id: id }} reset className="stack mt-2">
                    <label className="field">Priority<select className="input" name="priority">{PRIORITIES.map((x) => <option key={x}>{x}</option>)}</select></label>
                    <label className="field">Reason<input className="input" name="reason" /></label>
                    <p className="muted">Only Basil and Mishal Sir can change it. They will get your request.</p>
                    <div><Submit kind="quiet">Send request</Submit></div>
                  </Form>
                </details>
              )}
              {u.approval_tier >= 1 && t.status !== "completed" && (
                <Form op="setDue" hidden={{ task_id: id }} className="stack split"><label className="field">Due (IST)<input className="input" type="datetime-local" name="due_at" defaultValue={istInput(t.due_at)} /></label><div><Submit kind="quiet">Save due date</Submit></div></Form>
              )}
              {u.approval_tier >= 2 && t.status !== "completed" && (
                <>
                  <Form key={t.assigned_to} op="reassign" hidden={{ task_id: id }} className="stack split">
                    <label className="field">{t.owner ? "Reassign to" : "Assign to"}<select className="input" name="assigned_to">{eligible.map((x) => <option key={x.id} value={x.id}>{x.full_name}{x.is_on_leave ? " (on leave)" : ""}</option>)}</select></label>
                    <label className="field">Reason<input className="input" name="reason" /></label>
                    <div><Submit kind="quiet">{t.owner ? "Reassign" : "Assign"}</Submit></div>
                  </Form>
                  {OPEN.includes(t.status) && <Form op="setFocus" hidden={{ task_id: id }} className="split"><Submit kind="quiet">{t.focus_date === istDate() ? "Remove from Top Focus" : "Make today's Top Focus"}</Submit></Form>}
                </>
              )}
            </Section>
          )}
        </div>
      </div>
    </>
  );
}
