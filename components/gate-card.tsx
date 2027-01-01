import Link from "next/link";
import type { Row } from "@/lib/db";
import { q } from "@/lib/db";
import { GATE1_REASONS } from "@/lib/config";
import { creativeRole, type User } from "@/lib/services";
import { ago } from "@/lib/time";
import { Form, Submit } from "./form";
import { Icon } from "./icon";
import { GateFlags, Priority, TaskName } from "./ui";

/** Gate 1 decision controls: go-ahead, or refuse with a Gate 1 reason. Shown only to the scope approver. */
export function ScopeDecision({ task: t }: { task: Row }) {
  return (
    <div className="row mt-2 items-start">
      <Form op="goAhead" hidden={{ task_id: t.id }} className=""><Submit>Give go-ahead</Submit></Form>
      <details className="override"><summary className="btn btn-quiet">Not approved</summary>
        <Form op="rejectScope" hidden={{ task_id: t.id }} className="stack mt-3">
          <fieldset><legend>Gate 1 reason</legend>
            <div className="row">{GATE1_REASONS.map((r) => <label key={r} className="check"><input type="radio" name="reject_reason_tag" value={r} /> {r}</label>)}</div>
          </fieldset>
          <label className="field">Note for the creator <small>optional</small><input className="input" name="note" /></label>
          <div><Submit kind="danger">Mark as not approved</Submit></div>
        </Form>
      </details>
    </div>
  );
}

/** Mishal Sir's urgent sign-off for whichever gate is pending. A reason is always required (CF-4). */
export function OverrideForm({ task: t, versionId }: { task: Row; versionId?: number }) {
  return (
    <details className="override"><summary className="btn btn-quiet">Urgent override</summary>
      <Form op="overrideGate" hidden={{ task_id: t.id, version_id: versionId }} className="stack mt-3">
        <p className="muted">Passes {t.gate === "scope" ? "Gate 1 (go-ahead)" : "Gate 2 (Creative QA)"} now. Logged as an override with your reason.</p>
        <label className="field">Reason<input className="input" name="reason" /></label>
        <div><Submit kind="danger">Override and sign off</Submit></div>
      </Form>
    </details>
  );
}

/** One item waiting at a gate, with the actions this viewer may take on it from a list. */
export async function GateCard({ task: t, user }: { task: Row; user: User }) {
  const [v] = t.gate === "creative" ? await q(`SELECT id, label, links FROM creative_versions WHERE task_id=$1 ORDER BY version_no DESC LIMIT 1`, [t.id]) : [];
  const role = t.gate === "creative" ? creativeRole(user, t) : null;
  const tamil = t.tamil_self_written && <label className="check"><input type="checkbox" name="tamil_checked" /> I checked the self-written Tamil copy: {t.tamil_copy}</label>;
  const forwarded = t.forwarded_names?.length ? `forwarded to ${t.forwarded_names.join(" and ")}` : "";
  return (
    <div className="approve">
      <span className={`tile s-${t.status}`}><Icon name={t.gate === "scope" ? "scope" : t.stage_type} /></span>
      <div className="grow">
        <div className="row"><Link href={`/tasks/${t.id}`} className="title grow"><TaskName task={t} /></Link><Priority value={t.priority} /></div>
        <div className="meta">
          <span>{t.branch}</span>
          {t.gate === "scope" ? <span>From {t.creator} · {t.source_tag}</span> : <span>{v?.label} by {t.owner ?? "no owner"}</span>}
          <span className={t.sla_breached ? "late" : ""}>{t.gate === "scope" ? "Awaiting go-ahead" : "In Creative QA"}{forwarded && `, ${forwarded}`} for {ago(t.gate_since)}</span>
          <GateFlags task={t} />
          {v && Object.entries(v.links as Record<string, string>).map(([k, url]) => <a key={k} href={url} target="_blank" rel="noreferrer">{k}</a>)}
        </div>
        {t.gate === "scope" && t.instructions && <p className="muted mt-1 clamp">{t.instructions}</p>}
        {t.gate === "scope" && user.can_scope_approve && <ScopeDecision task={t} />}
        {t.gate === "creative" && v && role && (
          <Form op="approve" hidden={{ task_id: t.id, version_id: v.id }} className="stack mt-2">
            {tamil}
            <div className="row">
              <Submit>{role === "intervention" ? "Approve (management intervention)" : "Approve"}</Submit>
              <Link href={`/tasks/${t.id}`} className="btn btn-quiet">{role === "owner" ? "Review, send back or forward" : "Review"}</Link>
            </div>
          </Form>
        )}
        {user.can_override && !(t.gate === "scope" && user.can_scope_approve) && !(role && role !== "intervention") && (
          <div className="row mt-2 items-start"><Link href={`/tasks/${t.id}`} className="btn btn-quiet">Open</Link><OverrideForm task={t} versionId={v?.id} /></div>
        )}
      </div>
    </div>
  );
}
