// The working area of the task page, one component per kind of step.
import Link from "next/link";
import type { Row } from "@/lib/db";
import { COPY_FIELDS, OVERRUN_MINS, SHOOT_REASONS, copyFields, creativeFormats } from "@/lib/config";
import { fmtDateTime, istInput } from "@/lib/time";
import { Elapsed, Form, Submit } from "./form";
import { Empty, Value } from "./ui";

/** Google Drive files and direct image links show inline; anything else is a link. */
export function CreativePreview({ links }: { links: Record<string, string> }) {
  return (
    <div className="stack">
      {Object.entries(links).map(([name, url]) => {
        const u = new URL(url);
        const drive = u.hostname === "drive.google.com" && u.pathname.match(/^\/file\/d\/([\w-]+)/);
        const image = /\.(png|jpe?g|webp|gif|avif)$/i.test(u.pathname);
        return (
          <figure key={name}>
            <figcaption><a href={url} target="_blank" rel="noreferrer"><b>Open {name}</b></a></figcaption>
            {drive && <iframe className="preview mt-1" title={name} src={`https://drive.google.com/file/d/${drive[1]}/preview`} />}
            {/* eslint-disable-next-line @next/next/no-img-element -- arbitrary hosts, so next/image can't optimise it */}
            {image && <img className="preview mt-1" src={url} alt={name} referrerPolicy="no-referrer" />}
          </figure>
        );
      })}
    </div>
  );
}

export function CopyWork({ task, project, editable }: { task: Row; project: Row; editable: boolean }) {
  const fields = copyFields(project.workflow_type, project.requires_meta_ad, project.language);
  if (!editable) {
    const filled = fields.filter((f) => task.copy[f.key]);
    return filled.length ? <dl className="kv">{filled.map((f) => <div key={f.key}><dt>{COPY_FIELDS[f.key]}</dt><dd className="pre">{task.copy[f.key]}</dd></div>)}</dl> : <Empty>No copy written yet.</Empty>;
  }
  const short = ["headline", "cta", "hook", "hashtags"];
  const social = ["caption", "hashtags"];
  const box = (f: { key: string; required: boolean }) => (
    <label key={f.key} className="field">{COPY_FIELDS[f.key]} {!f.required && <small>optional: leave empty if the designer will write it</small>}
      {short.includes(f.key) ? <input className="input" name={f.key} defaultValue={task.copy[f.key]} />
        : <textarea className="input" name={f.key} rows={f.key === "seo_content" ? 16 : 4} defaultValue={task.copy[f.key]} />}
    </label>
  );
  const main = fields.filter((f) => !social.includes(f.key) && f.key !== "ad_copy"), posts = fields.filter((f) => social.includes(f.key) || f.key === "ad_copy");
  return (
    <Form className="stack wide-gap">
      <input type="hidden" name="task_id" value={task.id} />
      <fieldset className="stack"><legend>{project.workflow_type === "video" ? "In the video" : project.workflow_type === "seo" ? "On the page" : "On the poster"}</legend>{main.map(box)}</fieldset>
      {posts.length > 0 && <fieldset className="stack"><legend>With the post</legend>{posts.map(box)}</fieldset>}
      <div className="row"><Submit op="copyReady">Copy ready</Submit><Submit op="saveCopy" kind="quiet">Save draft</Submit></div>
    </Form>
  );
}

export function CreativeWork({ task, project, copy, next, previous }: { task: Row; project: Row; copy: Record<string, string>; next: number; previous?: Row }) {
  return (
    <Form op="submitVersion" hidden={{ task_id: task.id }}>
      {creativeFormats(project.workflow_type).map((f, i) => (
        <label key={f.key} className="field">{f.key} link {!f.required && <small>optional</small>}<input className="input" type="url" name={`link_${i}`} placeholder="https://" defaultValue={previous?.links[f.key]} /></label>
      ))}
      {project.language === "TA" && task.stage_type === "design" && (
        <label className="field">Tamil copy on the poster <small>if you change the writer&apos;s text, it is flagged as self-written for review</small>
          <textarea className="input" name="tamil_copy" lang="ta" rows={3} defaultValue={task.tamil_copy || copy.tamil_copy} /></label>
      )}
      <label className="field">Note for approvers <small>optional</small><input className="input" name="note" /></label>
      <label className="check"><input type="checkbox" name="is_final" /> Label this version Final instead of v{next}</label>
      <div><Submit>Submit for approval</Submit></div>
    </Form>
  );
}

export function NoteWork({ task, editable, auditId }: { task: Row; editable: boolean; auditId: number | null }) {
  if (!editable) return task.output_note ? <p className="pre">{task.output_note}</p> : <Empty>Nothing recorded yet.</Empty>;
  return (
    <>
      {auditId && <p className="mb-4"><Link href={`/projects/new?audit=${auditId}`} className="btn btn-primary">Launch a project from this finding</Link></p>}
      <Form op="completeTask" hidden={{ task_id: task.id }}>
        <label className="field">What was done? <small>include any links</small><textarea className="input" name="output_note" rows={6} /></label>
        <div><Submit kind={auditId ? "quiet" : "primary"}>Complete task</Submit></div>
      </Form>
    </>
  );
}

function ProofFields({ task }: { task: Row }) {
  const v = task.proof as Record<string, string>;
  if (task.stage_type === "ads") return (
    <>
      <label className="field">Meta Campaign ID<input className="input" name="campaign_id" defaultValue={v["Campaign ID"]} /></label>
      <label className="field">Ad Library link <small>optional</small><input className="input" type="url" name="ad_library" placeholder="https://" defaultValue={v["Ad Library"]} /></label>
      <div className="grid2">
        <label className="field">CPL (₹) <small>optional</small><input className="input" name="cpl" inputMode="decimal" defaultValue={v.CPL} /></label>
        <label className="field">ROAS <small>optional</small><input className="input" name="roas" inputMode="decimal" defaultValue={v.ROAS} /></label>
      </div>
    </>
  );
  if (task.stage_type === "seo_publish") return (
    <>
      <label className="field">Live page link<input className="input" type="url" name="live_url" placeholder="https://" defaultValue={v["Live page"]} /></label>
      <label className="field">Indexing and rank check<input className="input" name="rank_check" placeholder="Keyword, position, date checked" defaultValue={v["Rank check"]} /></label>
    </>
  );
  return task.required_proof.map((name: string, i: number) => (
    <label key={name} className="field">{name} post link<input className="input" type="url" name={`proof_${i}`} placeholder="https://" defaultValue={v[name]} /></label>
  ));
}
export function ProofWork({ task, editable, canCorrect }: { task: Row; editable: boolean; canCorrect: boolean }) {
  if (editable) return <Form op="completeTask" hidden={{ task_id: task.id }}><ProofFields task={task} /><div><Submit>Mark as completed</Submit></div></Form>;
  return (
    <>
      {Object.keys(task.proof).length ? <dl className="kv">{Object.entries(task.proof as Record<string, string>).map(([k, v]) => <div key={k}><dt>{k}</dt><dd><Value v={v} /></dd></div>)}</dl> : <Empty>No proof recorded yet.</Empty>}
      {canCorrect && (
        <details className="split"><summary>Correct the proof</summary>
          <Form op="correctProof" hidden={{ task_id: task.id }} className="stack mt-3"><ProofFields task={task} /><label className="field">Reason<input className="input" name="reason" /></label><div><Submit kind="quiet">Save correction</Submit></div></Form>
        </details>
      )}
    </>
  );
}

const Reasons = ({ name, value }: { name: string; value?: string }) => (
  <select className="input" name={name} defaultValue={value ?? ""}><option value="">Choose a reason</option>{SHOOT_REASONS.map((r) => <option key={r}>{r}</option>)}</select>
);
export function ShootWork({ task, shoot: s, workable, isShooter, canSchedule }: { task: Row; shoot?: Row; workable: boolean; isShooter: boolean; canSchedule: boolean }) {
  const timed = s?.status === "completed";
  return (
    <div className="stack">
      {s && (
        <dl className="kv">
          {s.planned_at && <div><dt>Planned</dt><dd>{fmtDateTime(s.planned_at)}, {s.planned_mins} min</dd></div>}
          {s.start_at && <div><dt>Actual</dt><dd>{fmtDateTime(s.start_at)}{s.end_at && ` to ${fmtDateTime(s.end_at)}, ${s.duration_mins} min`}{s.is_retroactive && " (entered by hand)"}</dd></div>}
          {s.overrun_flag && <div><dt>Over plan</dt><dd className="late">{s.duration_mins - s.planned_mins} min over{s.reason && `: ${s.reason}`}</dd></div>}
          {s.travel_mins > 0 && <div><dt>Travel and buffer</dt><dd>{s.travel_mins} min</dd></div>}
          {s.raw_url && <div><dt>Raw footage</dt><dd><Value v={s.raw_url} /></dd></div>}
        </dl>
      )}
      {s?.status === "in_field" && <p className="live"><strong><Elapsed since={s.start_at.toISOString()} /></strong> On shoot, timer running</p>}
      {workable && isShooter && (!s || s.status === "scheduled") && <Form op="startShoot" hidden={{ task_id: task.id }} className=""><Submit>Start shoot timer</Submit></Form>}
      {workable && s?.status === "in_field" && <Form op="stopShoot" hidden={{ task_id: task.id }} className=""><Submit>Stop timer</Submit></Form>}
      {workable && timed && (
        <Form op="completeShoot" hidden={{ task_id: task.id }} className="stack split">
          <label className="field">Raw footage link<input className="input" type="url" name="raw_url" placeholder="https://" /></label>
          <label className="field">Travel and buffer minutes <small>recorded separately, not added to shoot hours</small><input className="input" name="travel_mins" inputMode="numeric" defaultValue={0} /></label>
          {s.overrun_flag && <label className="field">Why did it run more than {OVERRUN_MINS} minutes over? <small>optional</small><Reasons name="overrun_reason" value={s.reason} /></label>}
          <div><Submit>Finish shoot and unlock editing</Submit></div>
        </Form>
      )}
      {canSchedule && (!s || s.status === "scheduled") && task.status !== "completed" && (
        <details className="split" open={!s}><summary>{s ? "Change the plan" : "Schedule this shoot"}</summary>
          <Form op="scheduleShoot" hidden={{ task_id: task.id }} className="stack mt-3">
            <div className="grid2">
              <label className="field">Date and time (IST)<input className="input" type="datetime-local" name="planned_at" defaultValue={istInput(s?.planned_at ?? null)} /></label>
              <label className="field">Planned minutes<input className="input" name="planned_mins" inputMode="numeric" defaultValue={s?.planned_mins ?? 120} /></label>
            </div>
            <div><Submit kind="quiet">Save plan</Submit></div>
          </Form>
        </details>
      )}
      {workable && (
        <details className="split"><summary>{timed ? "Correct the times" : "Forgot the timer? Enter times by hand"}</summary>
          <Form op="enterShootTime" hidden={{ task_id: task.id }} className="stack mt-3">
            <div className="grid2">
              <label className="field">Started (IST)<input className="input" type="datetime-local" name="start_at" defaultValue={istInput(s?.start_at ?? null)} /></label>
              <label className="field">Ended (IST)<input className="input" type="datetime-local" name="end_at" defaultValue={istInput(s?.end_at ?? null)} /></label>
            </div>
            <label className="field">Reason<Reasons name="reason" value={s?.reason} /></label>
            <div><Submit kind="quiet">Save times</Submit></div>
          </Form>
        </details>
      )}
    </div>
  );
}
