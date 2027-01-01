import Link from "next/link";
import { notFound } from "next/navigation";
import { Form, Submit } from "@/components/form";
import { OverrideForm } from "@/components/gate-card";
import { Discussion } from "@/components/discussion";
import { Empty, GateFlags, GateTrail, Head, History, Pipeline, Priority, Section, Status, Value } from "@/components/ui";
import { CreativePreview, CreativeWork, CopyWork, NoteWork, ProofWork, ShootWork } from "@/components/task-work";
import { activeUsers, requireUser } from "@/lib/auth";
import { COPY_FIELDS, CREATIVE, GATE1_REASONS, GATE2_REASONS, LANGS, OPEN, PRIORITIES, PUBLISHING, TASK_SOURCES, WORKFLOWS } from "@/lib/config";
import { q } from "@/lib/db";
import { comments, gateTrail, getTask, history, listTasks } from "@/lib/queries";
import { canSeeBranch, canStartDiscussion, canWorkOn, creativeRole } from "@/lib/services";
import { ago, fmtDateTime, istDate, istInput } from "@/lib/time";

export default async function Task({ params }: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  const id = Number((await params).id) || 0;
  const t = await getTask(q, id);
  if (!t || t.stage_type === "parent" || !canSeeBranch(u, t.branch_id)) notFound();
  const [[p], siblings, versions, legacy, [shoot], [meeting], findings, assets, events, people, thread] = await Promise.all([
    q(`SELECT * FROM projects WHERE id=$1`, [t.project_id]),
    t.project_id ? listTasks(q, null, { project: t.project_id }) : [],
    q(`SELECT v.*, u.full_name AS uploader FROM creative_versions v JOIN users u ON u.id=v.uploader_id JOIN tasks t ON t.id=v.task_id
       WHERE v.task_id=$1 OR ($2::int IS NOT NULL AND t.project_id=$2) ORDER BY v.version_no DESC`, [id, t.project_id]),
    // v5.1 three-tier sign-offs, kept read-only for history.
    q(`SELECT a.*, coalesce(u.full_name, x.full_name) AS approver FROM approvals a LEFT JOIN users u ON u.id=a.approver_id LEFT JOIN users x ON x.id=a.auto_bypassed_by
       JOIN tasks t ON t.id=a.task_id WHERE a.task_id=$1 OR t.project_id=$2 ORDER BY a.id`, [id, t.project_id]),
    q(`SELECT s.* FROM shoot_logs s JOIN tasks t ON t.id=s.task_id WHERE t.id=$1 OR ($2::int IS NOT NULL AND t.project_id=$2)`, [id, t.project_id]),
    q(`SELECT id, title FROM meetings WHERE task_id=$1 OR id=$2`, [id, t.meeting_id]),
    q(`SELECT * FROM market_audits WHERE task_id=$1 OR id=$2 ORDER BY id`, [id, t.audit_id]),
    q(`SELECT a.*, b.vault_url FROM branch_assets a JOIN branches b ON b.id=a.branch_id WHERE a.branch_id=$1 ORDER BY kind`, [t.branch_id]),
    history(q, "task", id), activeUsers(), comments(q, id),
  ]);
  const mine = canWorkOn(u, t), workable = mine && OPEN.includes(t.status) && !!t.assigned_to;
  const copyTask = siblings.find((s) => s.stage_type === "copy");
  const creative = CREATIVE.includes(t.stage_type) ? t : siblings.find((s) => CREATIVE.includes(s.stage_type));
  const isCreative = CREATIVE.includes(t.stage_type);
  // Gate 1 is carried by a one-off task itself, or by its project's Go-ahead step.
  const scopeStep = t.project_id ? siblings.find((s) => s.stage_type === "scope") : t;
  const trail = await gateTrail(q, [t.id, creative?.id, scopeStep?.id].filter(Boolean));
  const latest = versions.find((v) => v.task_id === creative?.id);
  const role = isCreative && t.gate === "creative" ? creativeRole(u, t) : null;
  const showCopy = copyTask && copyTask.id !== t.id && Object.values(copyTask.copy).some(Boolean) && copyTask.status === "completed";
  const lastNo = trail.logs.filter((g) => g.task_id === creative?.id && g.decision === "rejected").at(-1);
  const revoked = events.find((e) => e.action === "Approval revoked");
  const scopeNo = trail.logs.filter((g) => g.task_id === scopeStep?.id && g.decision === "rejected").at(-1);
  const eligible = people.filter((x) => x.id !== t.assigned_to && (!x.branch_ids || x.branch_ids.includes(t.branch_id)));
  const isCreator = t.created_by_user_id === u.id;
  const canEdit = !t.project_id && (isCreator || u.approval_tier >= 1) && t.status !== "completed";
  const forwardedToExec = people.some((x) => x.can_override && t.forwarded_to.includes(x.id));

  return (
    <>
      <Head title={t.title}>
        <GateFlags task={t} />
        {t.final_approved_at && <span className="chip s-completed">Final approved</span>}
        <Priority value={t.priority} /><Status value={t.status} />
      </Head>
      {siblings.length > 0 && <div className="mb-5"><Pipeline steps={siblings} current={t.id} /></div>}
      {t.status === "locked" && <p className="section">Locked until &ldquo;{t.waiting_for}&rdquo; is finished. It will unlock by itself and {t.owner ?? "the owner"} will get an alert.</p>}
      {t.status === "blocked" && (
        <div className="section"><b className="late">Blocked: {t.blocked_reason}</b>
          {mine && <Form op="unblockTask" hidden={{ task_id: id }} className="mt-3"><Submit>Resume task</Submit></Form>}</div>
      )}
      {t.status === "changes_requested" && (lastNo || revoked) && (
        lastNo && (!revoked || +lastNo.decided_at > +revoked.at)
          ? <div className="section"><b>Changes requested by {lastNo.actor} ({lastNo.reject_reason_tag})</b><p className="pre">{lastNo.note}</p></div>
          : <div className="section"><b>Approval revoked by {revoked.actor}</b><p className="pre">{revoked.detail}</p></div>
      )}

      <div className="cols">
        <div>
          {/* ---------- Gate 1 ---------- */}
          {scopeStep && scopeStep.status === "pending_go_ahead" && (scopeStep.id === t.id || !t.project_id || t.status === "locked") && (
            <Section title="Gate 1 · Scope / Go-Ahead">
              <p className="mb-3">Waiting for Basil&apos;s go-ahead for {ago(scopeStep.gate_since)}. Created by {t.creator}, source: <b>{t.source_tag}</b>.
                {scopeStep.id !== t.id && <> <Link href={`/tasks/${scopeStep.id}`}>Open the go-ahead step</Link>.</>}</p>
              {u.can_scope_approve && scopeStep.id === t.id && (
                <>
                  <Form op="goAhead" hidden={{ task_id: id }} className="stack">
                    {!t.project_id && (
                      <label className="field">Owner <small>{t.owner ? "keep or change" : "nobody is set yet"}</small>
                        <select className="input" name="assigned_to" defaultValue={t.assigned_to ?? ""}><option value="">{t.owner ? t.owner : "Decide later"}</option>
                          {eligible.map((x) => <option key={x.id} value={x.id}>{x.full_name}{x.is_on_leave ? " (on leave)" : ""}</option>)}</select></label>
                    )}
                    <label className="field">Note <small>optional</small><input className="input" name="note" /></label>
                    <div><Submit>Give go-ahead</Submit></div>
                  </Form>
                  <Form op="rejectScope" hidden={{ task_id: id }} className="stack split">
                    <fieldset><legend>Or mark as not approved</legend>
                      <div className="row">{GATE1_REASONS.map((r) => <label key={r} className="check"><input type="radio" name="reject_reason_tag" value={r} /> {r}</label>)}</div>
                    </fieldset>
                    <label className="field">Note for {t.creator} <small>optional</small><input className="input" name="note" /></label>
                    <div><Submit kind="danger">Not approved</Submit></div>
                  </Form>
                </>
              )}
              {u.can_override && !u.can_scope_approve && scopeStep.id === t.id && <div className="split"><OverrideForm task={t} /></div>}
            </Section>
          )}
          {scopeStep?.status === "rejected" && (
            <Section title="Gate 1 · Not approved">
              {scopeNo && <p><b>{scopeNo.reject_reason_tag}</b> by {scopeNo.actor}, {fmtDateTime(scopeNo.decided_at)}{scopeNo.note && `: ${scopeNo.note}`}</p>}
              {(isCreator || u.approval_tier >= 1) && (
                <Form op="resubmitScope" hidden={{ task_id: scopeStep.id }} className="stack split">
                  <p className="muted">{t.project_id ? <>Fix the brief on the <Link href={`/projects/${t.project_id}`}>project page</Link> first if needed.</> : "Edit the brief below first if needed."}</p>
                  <label className="field">What changed?<input className="input" name="note" /></label>
                  <div><Submit>Resubmit for go-ahead</Submit></div>
                </Form>
              )}
            </Section>
          )}

          {/* ---------- Gate 2 ---------- */}
          {isCreative && t.gate === "creative" && latest && (
            <Section title={`Gate 2 · Creative QA: ${latest.label}`}>
              <CreativePreview links={latest.links} />
              {latest.note && <p className="my-3">{latest.uploader}: {latest.note}</p>}
              {t.forwarded_names?.length > 0 && <p className="split"><b>Forwarded for review.</b> Current reviewers: Shehshadi and {t.forwarded_names.join(" and ")}.</p>}
              {role && (
                <Form op="approve" hidden={{ task_id: id, version_id: latest.id }} className="stack split">
                  {role === "intervention" && <p className="muted">This is pending with Shehshadi. Approving it now is recorded as a management intervention, with you as the approver.</p>}
                  {t.tamil_self_written && <label className="check"><input type="checkbox" name="tamil_checked" /> I checked the self-written Tamil copy</label>}
                  <label className="field">Note <small>optional</small><input className="input" name="note" /></label>
                  <div><Submit>{role === "intervention" ? "Approve (management intervention)" : "Approve: final approved"}</Submit></div>
                </Form>
              )}
              {(role === "owner" || role === "forwarded") && (
                <Form op="requestChanges" hidden={{ task_id: id, version_id: latest.id }} className="stack split">
                  <fieldset><legend>Or send it back</legend>
                    <div className="row">{GATE2_REASONS.map((r) => <label key={r} className="check"><input type="radio" name="reject_reason_tag" value={r} /> {r}</label>)}</div>
                  </fieldset>
                  <label className="field">What needs to change?<textarea className="input" name="note" rows={3} /></label>
                  <p className="muted">Copy Fix goes back to the writer first. The others go to {t.owner ?? "the creative's owner"}.</p>
                  <div><Submit kind="danger">Request changes</Submit></div>
                </Form>
              )}
              {role === "owner" && (
                <details className="split"><summary><b>Forward for management review</b></summary>
                  <Form op="forwardApproval" hidden={{ task_id: id, version_id: latest.id }} className="stack mt-3">
                    <fieldset><legend>Send to</legend>
                      <div className="row">{[["scope", "Basil"], ["executive", "Mishal Sir"], ["both", "Both"]].map(([v, l]) => <label key={v} className="check"><input type="radio" name="forward_to" value={v} defaultChecked={v === "scope"} /> {l}</label>)}</div>
                    </fieldset>
                    <label className="field">What is the doubt, risk or decision needed?<textarea className="input" name="reason" rows={3} /></label>
                    <p className="muted">It stays in your queue as well, and the same version is reviewed.</p>
                    <div><Submit kind="quiet">Forward</Submit></div>
                  </Form>
                </details>
              )}
              {role === "forwarded" && u.can_scope_approve && !forwardedToExec && (
                <details className="split"><summary><b>Escalate to Mishal Sir</b></summary>
                  <Form op="escalateApproval" hidden={{ task_id: id, version_id: latest.id }} className="stack mt-3">
                    <label className="field">Why does this need executive direction?<textarea className="input" name="reason" rows={3} /></label>
                    <div><Submit kind="quiet">Escalate</Submit></div>
                  </Form>
                </details>
              )}
              {u.can_override && !role && <div className="split"><OverrideForm task={t} versionId={latest.id} /></div>}
            </Section>
          )}
          {t.stage_type === "approval" && creative && (
            <Section title="Creative QA"><p>This step follows the creative. <Link href={`/tasks/${creative.id}`}>Open {creative.title}</Link> to review it.</p></Section>
          )}

          {t.stage_type === "copy" && <Section title={t.title.split(":")[0]}><CopyWork task={t} project={p} editable={workable} /></Section>}
          {isCreative && workable && (
            <Section title="Submit a version"><CreativeWork task={t} project={p} copy={copyTask?.copy ?? {}} next={(latest?.version_no ?? 0) + 1} previous={latest} /></Section>
          )}
          {t.stage_type === "shoot" && t.status !== "locked" && <Section title="Shoot"><ShootWork task={t} shoot={shoot} workable={workable} isShooter={t.assigned_to === u.id} canSchedule={mine || u.approval_tier >= 1} /></Section>}
          {t.stage_type === "note" && !["locked", "pending_go_ahead", "rejected"].includes(t.status) && <Section title="Outcome"><NoteWork task={t} editable={workable} auditId={u.approval_tier >= 1 ? t.audit_id : null} /></Section>}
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
                  <GateTrail logs={trail.logs} referrals={trail.referrals} versionId={v.id} />
                  {legacy.filter((a) => a.version_id === v.id).map((a) => (
                    <p key={a.id} className="muted">Before v5.2, tier {a.tier_level}: {a.decision} by {a.approver}, {fmtDateTime(a.decided_at)}{a.note && `. ${a.note}`}</p>
                  ))}
                  <p className="row">{Object.entries(v.links as Record<string, string>).map(([k, url]) => <a key={k} href={url} target="_blank" rel="noreferrer">{k}</a>)}</p>
                </div>
              ))}
              {isCreative && t.status === "completed" && u.approval_tier >= 2 && p.status === "active" && (
                <details><summary><b>Reopen this creative</b></summary>
                  <Form op="reopenCreative" hidden={{ task_id: id }} className="stack mt-3"><p className="muted">This cancels the approval and locks publishing until a new version passes Creative QA.</p>
                    <label className="field">Reason<input className="input" name="reason" /></label><div><Submit kind="danger">Reopen creative</Submit></div></Form>
                </details>
              )}
            </Section>
          )}
          {scopeStep && trail.logs.some((g) => g.task_id === scopeStep.id) && (
            <Section title="Go-ahead record"><GateTrail logs={trail.logs.filter((g) => g.task_id === scopeStep.id)} referrals={[]} /></Section>
          )}

          {showCopy && (
            <Section title="Copy to use">
              <dl className="kv">{Object.entries(COPY_FIELDS).filter(([k]) => copyTask.copy[k]).map(([k, label]) => <div key={k}><dt>{label}</dt><dd className="pre">{copyTask.copy[k]}</dd></div>)}</dl>
            </Section>
          )}
          {creative?.tamil_copy && (
            <Section title="Tamil copy on the poster">{creative.tamil_self_written && <p className="mb-2"><span className="focus">Tamil copy self-written</span></p>}<p className="pre text-lg" lang="ta">{creative.tamil_copy}</p></Section>
          )}
          <Section title="Discussion" count={thread.length} id="discussion">
            <Discussion taskId={id} comments={thread} canStart={canStartDiscussion(u)} isCreative={isCreative} />
          </Section>
          <Section title="Activity"><History events={events} /></Section>
        </div>

        <div>
          <Section title="Details">
            {t.instructions && <p className="pre mb-3">{t.instructions}</p>}
            <dl className="kv">
              <div><dt>Owner</dt><dd>{t.owner ?? "No owner yet"}{t.owner_on_leave && " (on leave)"}</dd></div>
              <div><dt>Due</dt><dd className={t.overdue ? "late" : ""}>{fmtDateTime(t.due_at)}</dd></div>
              <div><dt>Branch</dt><dd><Link href={`/branches/${t.branch_id}`}>{t.branch}</Link></dd></div>
              <div><dt>Source</dt><dd>{t.source_tag}</dd></div>
              <div><dt>Created by</dt><dd>{t.creator}, {fmtDateTime(t.created_at)}</dd></div>
              {t.final_approved_at && <div><dt>Final approved</dt><dd>{fmtDateTime(t.final_approved_at)}</dd></div>}
              {t.template_id && <div><dt>Routine</dt><dd><Link href="/routines">Recurring routine #{t.template_id}</Link></dd></div>}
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
            {(isCreator || u.approval_tier >= 1) && t.status !== "completed" && !["approval", "scope"].includes(t.stage_type) && (
              <Form key={String(t.spot_check_flag)} op="setSpotCheck" hidden={{ task_id: id, spot_check_flag: t.spot_check_flag ? null : 1 }} className="split">
                <p className="muted mb-2">For major launches, ads and other high-impact work. Basil sees it on his dashboard; it doesn&apos;t hold anything up.</p>
                <Submit kind="quiet">{t.spot_check_flag ? "Remove spot-check flag" : "Flag for Basil's spot-check"}</Submit>
              </Form>
            )}
          </Section>
          {canEdit && (
            <Section title="Edit brief">
              <Form op="editTask" hidden={{ task_id: id }}>
                <label className="field">Task title<input className="input" name="title" defaultValue={t.title} /></label>
                <label className="field">Brief<textarea className="input" name="instructions" rows={4} defaultValue={t.instructions} /></label>
                <label className="field">Source tag<select className="input" name="source_tag" defaultValue={TASK_SOURCES.includes(t.source_tag) ? t.source_tag : ""}>
                  <option value="" disabled>Choose a source</option>{TASK_SOURCES.map((s) => <option key={s}>{s}</option>)}</select></label>
                <div><Submit kind="quiet">Save</Submit></div>
              </Form>
            </Section>
          )}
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

          {!["approval", "scope"].includes(t.stage_type) && (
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
