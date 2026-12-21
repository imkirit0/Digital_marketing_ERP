// Every change to data goes through an operation in OPS. Each one checks permission and rules itself,
// so calling the endpoint directly gives no more power than the screens do.
import type { Q, Row } from "./db";
import { Denied, Input, UserError, isHttps } from "./form";
import * as C from "./config";
import { checkPassword, hashPassword } from "./password";
import { fmtDateTime, istDate } from "./time";

export type User = {
  id: number; username: string; full_name: string; role_title: string; role: string; approval_tier: number;
  skills: string[]; backup_ids: number[]; branch_ids: number[] | null; is_on_leave: boolean; is_active: boolean;
  must_change_password: boolean;
};
export type Result = { message: string; redirect?: string };
type Op = (q: Q, u: User, f: Input) => Promise<Result>;

// ---------- shared helpers ----------
export const log = (
  q: Q, actor: number | null, entity: string, id: number | null, action: string, detail = "", before?: unknown, after?: unknown,
) =>
  q(`INSERT INTO audit_events (actor_id, entity, entity_id, action, detail, before, after) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [
    actor, entity, id, action, detail,
    before === undefined ? null : JSON.stringify(before),
    after === undefined ? null : JSON.stringify(after),
  ]);

const notify = async (q: Q, userId: number | null, trigger: string, message: string, link: string, key: string | null = null) => {
  if (userId)
    await q(
      `INSERT INTO notifications (user_id, trigger_type, message, link, dedupe_key) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (dedupe_key) DO NOTHING`,
      [userId, trigger, message, link, key]);
};

function needTier(u: User, tier: number, what: string) {
  if (u.approval_tier < tier) throw new Denied(`You don't have permission to ${what}.`);
}
export const canSeeBranch = (u: User, id: number) => !u.branch_ids || u.branch_ids.includes(id);
function needBranch(u: User, id: number) {
  if (!canSeeBranch(u, id)) throw new Denied("You don't have access to this branch.");
}
async function activeBranch(q: Q, u: User, id: number) {
  const [b] = await q(`SELECT * FROM branches WHERE id=$1`, [id]);
  if (!b) throw new UserError("Choose a valid branch.");
  needBranch(u, id);
  if (!b.is_active) throw new UserError(`${b.name} is inactive, so new work can't be added to it.`);
  return b;
}
/** Approvers at a tier. Pass the branch whenever the news is about one, so nobody hears about work they can't open. */
const byTier = (q: Q, tier: number, branchId: number | null = null) =>
  q<User>(`SELECT * FROM users WHERE approval_tier=$1 AND is_active AND ($2::int IS NULL OR branch_ids IS NULL OR $2=ANY(branch_ids)) ORDER BY id`, [tier, branchId]);

async function assignee(q: Q, id: number, branchId: number): Promise<User> {
  const [a] = await q<User>(`SELECT * FROM users WHERE id=$1 AND is_active`, [id]);
  if (!a) throw new UserError("Choose an active team member.");
  if (!canSeeBranch(a, branchId)) throw new UserError(`${a.full_name} doesn't have access to this branch.`);
  return a;
}

/** Locks the project, then the task, so two people finishing sibling tasks can't race. */
async function lockTask(q: Q, u: User, id: number): Promise<Row> {
  await q(`SELECT 1 FROM projects WHERE id=(SELECT project_id FROM tasks WHERE id=$1) FOR UPDATE`, [id]);
  const [t] = await q(`SELECT * FROM tasks WHERE id=$1 FOR UPDATE`, [id]);
  if (!t) throw new UserError("This task no longer exists.");
  needBranch(u, t.branch_id);
  return t;
}
export const canWorkOn = (u: User, t: Row) => t.assigned_to === u.id || u.approval_tier >= 2;

async function workableTask(q: Q, u: User, f: Input, types?: string[]) {
  const t = await lockTask(q, u, f.int("task_id", "Task"));
  if (!canWorkOn(u, t)) throw new Denied("Only the person assigned to this task can do that.");
  if (types && !types.includes(t.stage_type)) throw new UserError("That action doesn't apply to this task.");
  if (t.status === "locked") {
    const [p] = await q(`SELECT title FROM tasks WHERE id=$1`, [t.predecessor_id]);
    throw new UserError(`This task is locked until "${p?.title ?? "the previous step"}" is finished.`);
  }
  if (!C.OPEN.includes(t.status)) throw new UserError(`This task is ${C.STATUS[t.status].toLowerCase()}, so it can't be changed.`);
  if (!t.assigned_to) throw new UserError("This task has no owner. Assign it before starting work.");
  return t;
}
const project = async (q: Q, id: number | null) => (id ? (await q(`SELECT * FROM projects WHERE id=$1`, [id]))[0] : null);
const link = (id: number) => `/tasks/${id}`;
async function tellOwner(q: Q, t: Row, trigger: string, message: string) {
  if (t.assigned_to) await notify(q, t.assigned_to, trigger, message, link(t.id));
  else for (const h of await byTier(q, 2, t.branch_id)) await notify(q, h.id, "Unassigned", `Needs an owner: ${t.title}`, link(t.id));
}
/** Sends a finished task back as a revision. Its owner may have left since, and then it needs a new one. */
async function sendBack(q: Q, id: number, trigger: string, message: string) {
  const [t] = await q(
    `UPDATE tasks SET status='changes_requested', completed_at=NULL, revision_count=revision_count+1,
       assigned_to=(SELECT u.id FROM users u WHERE u.id=tasks.assigned_to AND u.is_active) WHERE id=$1 RETURNING *`, [id]);
  await tellOwner(q, t, trigger, message);
}
async function noRunningTimer(q: Q, taskId: number) {
  if ((await q(`SELECT 1 FROM shoot_logs WHERE task_id=$1 AND status='in_field'`, [taskId])).length)
    throw new UserError("Stop the running shoot timer first.");
}

/** Completes a task once, unlocks what depends on it, and closes the parent when every child is done. */
async function finish(q: Q, u: User, t: Row) {
  const done = await q(
    `UPDATE tasks SET status='completed', completed_at=now(), approval_tier=NULL, tier_since=NULL
     WHERE id=$1 AND status<>'completed' RETURNING id`, [t.id]);
  if (!done.length) return;
  await log(q, u.id, "task", t.id, "Completed");
  // A step that was already done once and got sent back returns as a revision, not as new work.
  const next = await q(
    `UPDATE tasks SET status = CASE WHEN revision_count>0 THEN 'changes_requested' ELSE 'ready' END
     WHERE predecessor_id=$1 AND status='locked' AND stage_type<>'approval' RETURNING *`, [t.id]);
  for (const n of next) {
    await log(q, u.id, "task", n.id, "Unlocked", `"${t.title}" was finished`);
    const verb = t.stage_type === "copy" ? "Copy ready" : "Ready to start";
    await tellOwner(q, n, "CopyReady", `${verb}: ${n.title}`);
  }
  if (!t.parent_task_id) return;
  const [closed] = await q(
    `UPDATE tasks p SET status='completed', completed_at=now() WHERE p.id=$1 AND p.status<>'completed'
     AND NOT EXISTS (SELECT 1 FROM tasks c WHERE c.parent_task_id=p.id AND c.status<>'completed') RETURNING *`,
    [t.parent_task_id]);
  if (closed) {
    await q(`UPDATE projects SET status='completed' WHERE id=$1`, [closed.project_id]);
    await log(q, null, "project", closed.project_id, "Closed", "Every step is complete");
  }
}

/** Puts a creative in one approver tier's queue and keeps the visible Approval step in line with it. */
async function sendToTier(q: Q, t: Row, tier: number) {
  await q(`UPDATE tasks SET status='pending_approval', approval_tier=$2, tier_since=now() WHERE id=$1`, [t.id, tier]);
  const approvers = await byTier(q, tier, t.branch_id);
  await q(`UPDATE tasks SET status='pending_approval', assigned_to=$2 WHERE predecessor_id=$1 AND stage_type='approval'`,
    [t.id, approvers[0]?.id ?? null]);
  // With nobody at this tier for the branch, the next tier can still approve by fast track.
  for (const a of approvers.length ? approvers : await byTier(q, tier + 1, t.branch_id)) await notify(q, a.id, "PendingApproval", `Waiting for your approval: ${t.title}`, link(t.id));
}
const relockApproval = (q: Q, id: number) =>
  q(`UPDATE tasks SET status='locked', assigned_to=NULL, completed_at=NULL WHERE predecessor_id=$1 AND stage_type='approval'`, [id]);

const latestVersion = async (q: Q, id: number) =>
  (await q(`SELECT * FROM creative_versions WHERE task_id=$1 ORDER BY version_no DESC LIMIT 1`, [id]))[0];

async function reviewable(q: Q, u: User, f: Input) {
  const t = await lockTask(q, u, f.int("task_id", "Task"));
  if (!C.CREATIVE.includes(t.stage_type)) throw new UserError("Only creatives go through approval.");
  if (u.approval_tier < 1) throw new Denied("Only approvers can review creatives.");
  if (t.status !== "pending_approval") throw new UserError("This creative is no longer waiting for approval.");
  if (u.approval_tier < t.approval_tier) throw new Denied(`This creative is waiting at tier ${t.approval_tier}, above your approval level.`);
  const v = await latestVersion(q, t.id);
  if (v.id !== f.int("version_id", "Version"))
    throw new UserError("A newer version was submitted while you were reviewing. Refresh to see it before deciding.");
  return { t, v };
}

const CREDENTIAL = /pass\s*(word|wd|code|phrase)|\bpwd\b|\bpin\s*[:=]|api[ _-]?key|secret|\btoken\b|credential|:\/\/[^/\s]+:[^/\s]+@/i;

async function setPriorityOn(q: Q, u: User, t: Row, value: string, reason: string) {
  await q(`UPDATE tasks SET priority=$2 WHERE id=$1`, [t.id, value]);
  await log(q, u.id, "task", t.id, t.priority ? "Priority changed" : "Priority set", reason, { priority: t.priority }, { priority: value });
}

/** Column names come from the code below, never from input. */
async function insertTask(q: Q, u: User, v: Record<string, unknown>) {
  const cols = Object.keys(v);
  const [t] = await q(
    `INSERT INTO tasks (created_by, ${cols.join(",")}) VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(",")}) RETURNING *`,
    [u.id, ...Object.values(v)]);
  await log(q, u.id, "task", t.id, "Created");
  return t;
}

// ---------- working on a task ----------
const startTask: Op = async (q, u, f) => {
  const t = await workableTask(q, u, f);
  if (t.status === "in_progress") throw new UserError("This task is already in progress.");
  await q(`UPDATE tasks SET status='in_progress' WHERE id=$1`, [t.id]);
  await log(q, u.id, "task", t.id, "Started");
  return { message: "Task started" };
};

const blockTask: Op = async (q, u, f) => {
  const t = await workableTask(q, u, f);
  await noRunningTimer(q, t.id);
  const reason = f.req("reason", "What is blocking it", 500);
  await q(`UPDATE tasks SET status='blocked', blocked_reason=$2 WHERE id=$1`, [t.id, reason]);
  await log(q, u.id, "task", t.id, "Blocked", reason);
  for (const h of await byTier(q, 2, t.branch_id)) await notify(q, h.id, "Blocked", `Blocked: ${t.title}`, link(t.id));
  return { message: "Marked as blocked. Basil has been told" };
};

const unblockTask: Op = async (q, u, f) => {
  const t = await lockTask(q, u, f.int("task_id", "Task"));
  if (!canWorkOn(u, t)) throw new Denied("Only the person assigned to this task can do that.");
  if (t.status !== "blocked") throw new UserError("This task isn't blocked.");
  await q(`UPDATE tasks SET status='in_progress', blocked_reason=NULL WHERE id=$1`, [t.id]);
  await log(q, u.id, "task", t.id, "Unblocked");
  return { message: "Task resumed" };
};

async function storeCopy(q: Q, u: User, f: Input) {
  const t = await workableTask(q, u, f, ["copy"]);
  const p = await project(q, t.project_id);
  const fields = C.copyFields(p.workflow_type, p.requires_meta_ad, p.language);
  const next = Object.fromEntries(fields.map(({ key }) => [key, f.str(key, 20000)]));
  await q(`UPDATE tasks SET copy=$2, status='in_progress' WHERE id=$1`, [t.id, JSON.stringify(next)]);
  if (fields.some(({ key }) => (t.copy[key] ?? "") !== next[key])) await log(q, u.id, "task", t.id, "Copy saved", "", t.copy, next);
  return { t, fields, next };
}
const saveCopy: Op = async (q, u, f) => {
  await storeCopy(q, u, f);
  return { message: "Draft saved" };
};
const copyReady: Op = async (q, u, f) => {
  const { t, fields, next } = await storeCopy(q, u, f);
  const missing = fields.filter((x) => x.required && !next[x.key]).map((x) => C.COPY_FIELDS[x.key]);
  if (missing.length) throw new UserError(`Fill in before marking copy ready: ${missing.join(", ")}.`);
  await finish(q, u, t);
  return { message: "Copy ready. The next step is unlocked" };
};

const submitVersion: Op = async (q, u, f) => {
  const t = await workableTask(q, u, f, C.CREATIVE);
  const p = await project(q, t.project_id);
  const links: Record<string, string> = {};
  C.creativeFormats(p.workflow_type).forEach(({ key, required }, i) => {
    const v = required ? f.url(`link_${i}`, `${key} link`) : f.optUrl(`link_${i}`, `${key} link`);
    if (v) links[key] = v;
  });
  let tamil = "", selfWritten = false;
  if (p.language === "TA" && t.stage_type === "design") {
    const [c] = await q(`SELECT copy FROM tasks WHERE project_id=$1 AND stage_type='copy'`, [p.id]);
    const fromWriter = c?.copy.tamil_copy ?? "";
    tamil = f.str("tamil_copy") || fromWriter;
    if (!tamil) throw new UserError("Tamil copy is required: the writer didn't supply any, so add what you used on the poster.");
    selfWritten = tamil !== fromWriter;
  }
  const prev = await latestVersion(q, t.id);
  const no = (prev?.version_no ?? 0) + 1;
  const label = f.bool("is_final") ? "Final" : `v${no}`;
  await q(`INSERT INTO creative_versions (task_id, version_no, label, links, note, uploader_id) VALUES ($1,$2,$3,$4,$5,$6)`,
    [t.id, no, label, JSON.stringify(links), f.str("note", 1000), u.id]);
  await q(`UPDATE tasks SET tamil_copy=$2, tamil_self_written=$3 WHERE id=$1`, [t.id, tamil, selfWritten]);
  await log(q, u.id, "task", t.id, `Submitted ${label}`);
  await sendToTier(q, t, 1);
  return { message: `${label} sent for approval` };
};

// ---------- approval ----------
const approve: Op = async (q, u, f) => {
  const { t, v } = await reviewable(q, u, f);
  const p = await project(q, t.project_id);
  const pending: number = t.approval_tier;
  if (pending === 1 && t.tamil_self_written && !f.bool("tamil_checked"))
    throw new UserError("Confirm you checked the self-written Tamil copy before approving.");
  if (pending < u.approval_tier) {
    const reason = f.req("override_reason", "A reason for skipping the lower approval tiers", 500);
    for (let tier = pending; tier < u.approval_tier; tier++)
      await q(`INSERT INTO approvals (task_id, version_id, tier_level, decision, auto_bypassed_by, note) VALUES ($1,$2,$3,'Bypassed',$4,$5)`,
        [t.id, v.id, tier, u.id, `Auto-approved via ${u.full_name} sign-off. ${reason}`]);
    await log(q, u.id, "task", t.id, "Approval override", reason, { pending_tier: pending }, { approved_by_tier: u.approval_tier });
  }
  await q(`INSERT INTO approvals (task_id, version_id, tier_level, decision, approver_id, note) VALUES ($1,$2,$3,'Approved',$4,$5)`,
    [t.id, v.id, u.approval_tier, u.id, f.str("note", 1000)]);
  await log(q, u.id, "task", t.id, `Approved ${v.label}`, `Tier ${u.approval_tier}`);

  const next = u.approval_tier === 1 ? 2 : u.approval_tier === 2 && p.needs_final_signoff ? 3 : null;
  if (next) {
    await sendToTier(q, t, next);
    return { message: next === 2 ? "Approved. Now with Basil" : "Approved. Now with Mishal Sir" };
  }
  await finish(q, u, t);
  const [step] = await q(`SELECT * FROM tasks WHERE predecessor_id=$1 AND stage_type='approval'`, [t.id]);
  if (step) await finish(q, u, step);
  return { message: "Final approved. Publishing is unlocked" };
};

const requestChanges: Op = async (q, u, f) => {
  const { t, v } = await reviewable(q, u, f);
  const tag = f.oneOf("reason_tag", "Reason", C.REASON_TAGS);
  const note = f.req("note", "A note explaining the change", 2000);
  await q(`INSERT INTO approvals (task_id, version_id, tier_level, decision, approver_id, reason_tag, note) VALUES ($1,$2,$3,'Changes requested',$4,$5,$6)`,
    [t.id, v.id, u.approval_tier, u.id, tag, note]);
  await log(q, u.id, "task", t.id, "Changes requested", `${tag}: ${note}`);
  await relockApproval(q, t.id);
  const p = await project(q, t.project_id);
  const [c] = tag === "Copy" ? await q(`SELECT * FROM tasks WHERE project_id=$1 AND stage_type='copy'`, [p.id]) : [];
  // Copy problems go back to the writer; the creative reopens by itself once the copy is ready again.
  await q(`UPDATE tasks SET status=$2, approval_tier=NULL, tier_since=NULL, revision_count=revision_count+1 WHERE id=$1`,
    [t.id, c ? "locked" : "changes_requested"]);
  if (c) {
    // Stages between copy and this creative (a video's shoot) are already done, so hang the unlock off the copy.
    await q(`UPDATE tasks SET predecessor_id=$2 WHERE id=$1`, [t.id, c.id]);
    await log(q, u.id, "task", c.id, "Changes requested", note);
    await sendBack(q, c.id, "ChangesNeeded", `Copy changes requested: ${c.title}`);
  }
  await notify(q, t.assigned_to, "ChangesNeeded", c ? `On hold for new copy: ${t.title}` : `Changes requested: ${t.title}`, link(t.id));
  if (tag === "Brief") await notify(q, p.created_by, "ChangesNeeded", `Brief needs a fix: ${p.name}`, `/projects/${p.id}`);
  return { message: c ? "Sent back to the writer" : "Sent back for changes" };
};

const reopenCreative: Op = async (q, u, f) => {
  needTier(u, 2, "reopen an approved creative");
  const t = await lockTask(q, u, f.int("task_id", "Task"));
  if (!C.CREATIVE.includes(t.stage_type) || t.status !== "completed") throw new UserError("Only an approved creative can be reopened.");
  const reason = f.req("reason", "Reason", 500);
  const [a] = await q(`SELECT id FROM tasks WHERE predecessor_id=$1 AND stage_type='approval'`, [t.id]);
  const out = await q(`SELECT status FROM tasks WHERE predecessor_id=$1`, [a.id]);
  if (out.some((x) => x.status === "completed")) throw new UserError("This creative is already published, so it can't be reopened.");
  await q(`UPDATE tasks SET status='locked' WHERE predecessor_id=$1`, [a.id]);
  await relockApproval(q, t.id);
  const v = await latestVersion(q, t.id);
  await q(`INSERT INTO approvals (task_id, version_id, tier_level, decision, approver_id, note) VALUES ($1,$2,$3,'Revoked',$4,$5)`,
    [t.id, v.id, u.approval_tier, u.id, reason]);
  await log(q, u.id, "task", t.id, "Approval revoked", reason);
  await sendBack(q, t.id, "ChangesNeeded", `Reopened for changes: ${t.title}`);
  return { message: "Reopened. It needs approval again" };
};

// ---------- publishing proof ----------
function readProof(t: Row, f: Input): Record<string, string> {
  if (t.stage_type === "ads") {
    const out: Record<string, string> = { "Campaign ID": f.req("campaign_id", "Campaign ID", 100) };
    const lib = f.optUrl("ad_library", "Ad Library link");
    if (lib) out["Ad Library"] = lib;
    for (const [k, label] of [["cpl", "CPL"], ["roas", "ROAS"]]) {
      const v = f.str(k, 20);
      if (v && !/^\d+(\.\d+)?$/.test(v)) throw new UserError(`${label} must be a number.`);
      if (v) out[label] = v;
    }
    return out;
  }
  if (t.stage_type === "seo_publish")
    return { "Live page": f.url("live_url", "Live page link"), "Rank check": f.req("rank_check", "Rank check", 500) };
  const missing = t.required_proof.filter((_: string, i: number) => !isHttps(f.str(`proof_${i}`, 2000)));
  if (missing.length) throw new UserError(`Add a live https:// link for: ${missing.join(", ")}.`);
  return Object.fromEntries(t.required_proof.map((k: string, i: number) => [k, f.str(`proof_${i}`, 2000)]));
}

const completeTask: Op = async (q, u, f) => {
  const t = await workableTask(q, u, f, [...C.PUBLISHING, "note", "audit"]);
  if (t.stage_type === "note") {
    await q(`UPDATE tasks SET output_note=$2 WHERE id=$1`, [t.id, f.req("output_note", "What was done", 10000)]);
  } else if (t.stage_type === "audit") {
    if (!(await q(`SELECT 1 FROM market_audits WHERE task_id=$1 LIMIT 1`, [t.id])).length)
      throw new UserError("Log at least one finding for this audit first.");
  } else {
    await q(`UPDATE tasks SET proof=$2 WHERE id=$1`, [t.id, JSON.stringify(readProof(t, f))]);
  }
  await finish(q, u, t);
  return { message: "Task completed" };
};

const correctProof: Op = async (q, u, f) => {
  needTier(u, 2, "change proof on a completed task");
  const t = await lockTask(q, u, f.int("task_id", "Task"));
  if (!C.PUBLISHING.includes(t.stage_type) || t.status !== "completed") throw new UserError("Only completed publishing tasks have proof to correct.");
  const reason = f.req("reason", "Reason", 500);
  const proof = readProof(t, f);
  await q(`UPDATE tasks SET proof=$2 WHERE id=$1`, [t.id, JSON.stringify(proof)]);
  await log(q, u.id, "task", t.id, "Proof corrected", reason, t.proof, proof);
  return { message: "Proof corrected" };
};

// ---------- shoots ----------
const shootFor = async (q: Q, id: number) => (await q(`SELECT * FROM shoot_logs WHERE task_id=$1 FOR UPDATE`, [id]))[0];

const flagOverrun = async (q: Q, t: Row, s: Row) => {
  if (s.overrun_flag)
    for (const h of await byTier(q, 2, t.branch_id))
      await notify(q, h.id, "ShootOverrun", `Shoot ran ${s.duration_mins - s.planned_mins} min over plan: ${t.title}`, link(t.id), `overrun:${s.id}:${h.id}`);
};

const scheduleShoot: Op = async (q, u, f) => {
  const t = await lockTask(q, u, f.int("task_id", "Task"));
  if (t.stage_type !== "shoot") throw new UserError("Only shoot tasks can be scheduled.");
  if (!canWorkOn(u, t) && u.approval_tier < 1) throw new Denied("Only the shooter or a manager can schedule this shoot.");
  if (!t.assigned_to) throw new UserError("Assign someone to this shoot before scheduling it.");
  const s = await shootFor(q, t.id);
  if (s && s.status !== "scheduled") throw new UserError("This shoot has already started.");
  const at = f.ist("planned_at", "Shoot date and time"), mins = f.int("planned_mins", "Planned minutes");
  await q(
    `INSERT INTO shoot_logs (task_id, branch_id, shooter_id, planned_at, planned_mins) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (task_id) DO UPDATE SET shooter_id=$3, planned_at=$4, planned_mins=$5`,
    [t.id, t.branch_id, t.assigned_to, at, mins]);
  await log(q, u.id, "task", t.id, "Shoot scheduled", `${fmtDateTime(at)}, ${mins} min`);
  return { message: "Shoot scheduled" };
};

const startShoot: Op = async (q, u, f) => {
  const t = await workableTask(q, u, f, ["shoot"]);
  if (t.assigned_to !== u.id) throw new Denied("Only the assigned shooter can start the timer.");
  const s = await shootFor(q, t.id);
  if (s && s.status !== "scheduled") throw new UserError("This shoot has already been timed.");
  if ((await q(`SELECT 1 FROM shoot_logs WHERE shooter_id=$1 AND status='in_field'`, [u.id])).length)
    throw new UserError("Another shoot timer is already running. Stop it first.");
  await q(
    `INSERT INTO shoot_logs (task_id, branch_id, shooter_id, start_at, status) VALUES ($1,$2,$3,now(),'in_field')
     ON CONFLICT (task_id) DO UPDATE SET start_at=now(), status='in_field', shooter_id=$3`, [t.id, t.branch_id, u.id]);
  await q(`UPDATE tasks SET status='in_progress' WHERE id=$1`, [t.id]);
  await log(q, u.id, "task", t.id, "Shoot started");
  return { message: "On shoot. Timer running" };
};

const stopShoot: Op = async (q, u, f) => {
  const t = await workableTask(q, u, f, ["shoot"]);
  const s = await shootFor(q, t.id);
  if (s?.status !== "in_field") throw new UserError("No timer is running for this shoot.");
  const [r] = await q(
    `UPDATE shoot_logs SET end_at=clock_timestamp(), status='completed',
       duration_mins=greatest(1, round(extract(epoch FROM clock_timestamp()-start_at)/60))::int WHERE id=$1 RETURNING *`, [s.id]);
  await log(q, u.id, "task", t.id, "Shoot stopped", `${r.duration_mins} min`);
  await flagOverrun(q, t, r);
  return { message: `Shoot stopped at ${r.duration_mins} min` };
};

const enterShootTime: Op = async (q, u, f) => {
  const t = await workableTask(q, u, f, ["shoot"]);
  const start = f.ist("start_at", "Start time"), end = f.ist("end_at", "End time");
  if (end <= start) throw new UserError("End time must be after the start time.");
  if (+end > Date.now()) throw new UserError("End time can't be in the future.");
  const reason = f.oneOf("reason", "Reason", C.SHOOT_REASONS);
  const before = await shootFor(q, t.id);
  const mins = Math.round((+end - +start) / 60000);
  const [s] = await q(
    `INSERT INTO shoot_logs (task_id, branch_id, shooter_id, start_at, end_at, duration_mins, reason, is_retroactive, status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,true,'completed')
     ON CONFLICT (task_id) DO UPDATE SET start_at=$4, end_at=$5, duration_mins=$6, reason=$7, is_retroactive=true, status='completed' RETURNING *`,
    [t.id, t.branch_id, t.assigned_to, start, end, mins, reason]);
  await log(q, u.id, "task", t.id, "Shoot time entered by hand", reason, before ?? null, s);
  await flagOverrun(q, t, s);
  return { message: `Shoot time saved: ${mins} min` };
};

const completeShoot: Op = async (q, u, f) => {
  const t = await workableTask(q, u, f, ["shoot"]);
  const s = await shootFor(q, t.id);
  const raw = f.str("raw_url", 2000);
  const missing = [];
  if (!s?.duration_mins || s.status !== "completed") missing.push("actual shoot duration (stop the timer or enter the times)");
  if (!isHttps(raw)) missing.push("raw footage link (https://)");
  if (missing.length) throw new UserError(`Editing stays locked. Still missing: ${missing.join(" and ")}.`);
  const reason = f.str("overrun_reason") ? f.oneOf("overrun_reason", "Overrun reason", C.SHOOT_REASONS) : s.reason;
  await q(`UPDATE shoot_logs SET raw_url=$2, travel_mins=$3, reason=$4 WHERE id=$1`,
    [s.id, raw, f.optInt("travel_mins", "Travel minutes", 0) ?? 0, reason]);
  await finish(q, u, t);
  return { message: "Footage logged. Editing is unlocked" };
};

// ---------- ownership, dates, priority ----------
async function moveTask(q: Q, u: User, t: Row, to: User, reason: string) {
  if (t.status === "completed") throw new UserError("Completed tasks can't be reassigned.");
  if (t.stage_type === "approval" || t.stage_type === "parent") throw new UserError("This step is managed automatically.");
  if (t.assigned_to === to.id) throw new UserError(`${to.full_name} already has this task.`);
  await noRunningTimer(q, t.id);
  const [prev] = await q(`SELECT full_name FROM users WHERE id=$1`, [t.assigned_to]);
  await q(`UPDATE tasks SET assigned_to=$2, focus_date=NULL WHERE id=$1`, [t.id, to.id]);
  await q(`UPDATE shoot_logs SET shooter_id=$2 WHERE task_id=$1 AND status='scheduled'`, [t.id, to.id]);
  await log(q, u.id, "task", t.id, "Reassigned", reason, { owner: prev?.full_name ?? null }, { owner: to.full_name });
  if (t.status !== "locked") await notify(q, to.id, "Assigned", `Assigned to you: ${t.title}`, link(t.id));
}
const reassign: Op = async (q, u, f) => {
  needTier(u, 2, "reassign tasks");
  const t = await lockTask(q, u, f.int("task_id", "Task"));
  const to = await assignee(q, f.int("assigned_to", "New owner"), t.branch_id);
  await moveTask(q, u, t, to, f.req("reason", "Reason", 500));
  return { message: `Reassigned to ${to.full_name}` };
};

const handOver: Op = async (q, u, f) => {
  const from = f.int("user_id", "Team member");
  if (from !== u.id) needTier(u, 2, "hand over someone else's tasks");
  const [owner] = await q<User>(`SELECT * FROM users WHERE id=$1`, [from]);
  if (!owner) throw new UserError("Choose a valid team member.");
  const to = f.int("backup_id", "Backup");
  if (u.approval_tier < 2 && !owner.backup_ids.includes(to)) throw new Denied("You can only hand work to your own backup.");
  const ids = f.ints("task_ids");
  if (!ids.length) throw new UserError("Tick at least one task to hand over.");
  for (const id of ids.sort((a, b) => a - b)) {
    const t = await lockTask(q, u, id);
    if (t.assigned_to !== from) throw new UserError(`"${t.title}" has already moved. Refresh and try again.`);
    await moveTask(q, u, t, await assignee(q, to, t.branch_id), `Backup cover for ${owner.full_name}`);
  }
  return { message: `${ids.length} task${ids.length > 1 ? "s" : ""} handed over` };
};

const setDue: Op = async (q, u, f) => {
  needTier(u, 1, "change due dates");
  const t = await lockTask(q, u, f.int("task_id", "Task"));
  const due = f.ist("due_at", "Due date");
  await q(`UPDATE tasks SET due_at=$2 WHERE id=$1`, [t.id, due]);
  await log(q, u.id, "task", t.id, "Due date changed", "", { due_at: t.due_at }, { due_at: due });
  return { message: "Due date saved" };
};

const setPriority: Op = async (q, u, f) => {
  needTier(u, 2, "set or change task priority");
  const t = await lockTask(q, u, f.int("task_id", "Task"));
  const value = f.oneOf("priority", "Priority", C.PRIORITIES);
  const reason = f.req("reason", "A reason for the priority", 500);
  if (value === t.priority) throw new UserError(`This task is already ${value}.`);
  await setPriorityOn(q, u, t, value, reason);
  return { message: `Priority set to ${value}` };
};

const requestPriority: Op = async (q, u, f) => {
  const t = await lockTask(q, u, f.int("task_id", "Task"));
  const value = f.oneOf("priority", "Priority", C.PRIORITIES), reason = f.req("reason", "Reason", 500);
  await log(q, u.id, "task", t.id, "Priority change requested", reason, { priority: t.priority }, { requested: value });
  for (const tier of [2, 3])
    for (const h of await byTier(q, tier, t.branch_id))
      await notify(q, h.id, "PriorityRequest", `${u.full_name} asks for ${value} on ${t.title}: ${reason}`, link(t.id));
  return { message: "Request sent. The priority hasn't changed" };
};

const setFocus: Op = async (q, u, f) => {
  needTier(u, 2, "set Top Focus");
  const t = await lockTask(q, u, f.int("task_id", "Task"));
  const today = istDate();
  if (t.focus_date === today) {
    await q(`UPDATE tasks SET focus_date=NULL WHERE id=$1`, [t.id]);
    await log(q, u.id, "task", t.id, "Top Focus removed");
    return { message: "Removed from Top Focus" };
  }
  if (!t.assigned_to || !C.OPEN.includes(t.status)) throw new UserError("Only an open, assigned task can be a Top Focus.");
  await q(`SELECT 1 FROM users WHERE id=$1 FOR UPDATE`, [t.assigned_to]);
  const [{ n }] = await q(`SELECT count(*)::int n FROM tasks WHERE assigned_to=$1 AND focus_date=$2 AND status<>'completed'`, [t.assigned_to, today]);
  if (n >= C.MAX_FOCUS) throw new UserError(`They already have ${C.MAX_FOCUS} Top Focus tasks today. Remove one first.`);
  await q(`UPDATE tasks SET focus_date=$2 WHERE id=$1`, [t.id, today]);
  await log(q, u.id, "task", t.id, "Set as Top Focus", today);
  return { message: "Set as today's Top Focus" };
};

const toggleLeave: Op = async (q, u, f) => {
  const id = f.optInt("user_id", "Team member") ?? u.id;
  if (id !== u.id) needTier(u, 2, "change someone else's leave");
  const [r] = await q(`UPDATE users SET is_on_leave = NOT is_on_leave WHERE id=$1 RETURNING full_name, is_on_leave`, [id]);
  if (!r) throw new UserError("Choose a valid team member.");
  await log(q, u.id, "user", id, r.is_on_leave ? "Leave started" : "Back from leave");
  if (!r.is_on_leave) return { message: "Marked as available" };
  const [{ n }] = await q(
    `SELECT count(*)::int n FROM tasks WHERE assigned_to=$1 AND status NOT IN ('completed','locked') AND stage_type NOT IN ('parent','approval')`, [id]);
  if (n) for (const h of await byTier(q, 2)) await notify(q, h.id, "Leave", `${r.full_name} is on leave with ${n} open task${n > 1 ? "s" : ""}`, `/team/${id}`);
  return { message: "Marked as on leave", redirect: n ? `/team/${id}` : undefined };
};

// ---------- projects and one-off tasks ----------
const readBrief = (f: Input) => ({
  name: f.req("name", "Project name", 200),
  goal: f.req("goal", "Goal", 1000),
  offer: f.str("offer", 1000),
  insight: f.str("insight", 3000),
  brief_text: f.req("brief_text", "Brief", 10000),
});

const createProject: Op = async (q, u, f) => {
  needTier(u, 1, "create projects");
  const branch = await activeBranch(q, u, f.int("branch_id", "Branch"));
  const type = f.oneOf("workflow_type", "Workflow", Object.keys(C.WORKFLOWS));
  const b = readBrief(f);
  const language = f.oneOf("language", "Language", Object.keys(C.LANGS));
  const start = f.date("start_date", "Start date"), end = f.date("end_date", "End date");
  if (end < start) throw new UserError("End date can't be before the start date.");
  const metaAd = type === "campaign" || (type === "video" && f.bool("requires_meta_ad"));
  // Only Basil and Mishal Sir may waive Mishal Sir's sign-off.
  const finalSignoff = u.approval_tier < 2 || !f.bool("skip_final_signoff");
  const platforms = f.list("platforms");
  const auditId = f.optInt("audit_id", "Audit");

  const [p] = await q(
    `INSERT INTO projects (branch_id,name,workflow_type,goal,offer,insight,brief_text,language,requires_meta_ad,needs_final_signoff,start_date,end_date,created_by,source_audit_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
    [branch.id, b.name, type, b.goal, b.offer, b.insight, b.brief_text, language, metaAd, finalSignoff, start, end, u.id, auditId]);
  await log(q, u.id, "project", p.id, "Created");
  const base = { project_id: p.id, branch_id: branch.id, requires_meta_ad: metaAd };
  const parent = await insertTask(q, u, { ...base, stage_key: "parent", stage_type: "parent", step_order: 0, title: b.name, status: "in_progress", assigned_to: u.id });

  const stages = C.stagesFor(type, metaAd);
  const depth: Record<string, number> = {};
  for (const s of stages) depth[s.key] = s.after ? depth[s.after] + 1 : 1;
  const last = Math.max(...Object.values(depth));
  const DAY = 86_400_000;
  const from = +new Date(`${start}T17:30:00+05:30`), days = (+new Date(end) - +new Date(start)) / DAY;
  const ids: Record<string, number> = {};
  let briefTask: Row;
  for (const s of stages) {
    const proof = (C.PLATFORMS[s.type] ?? []).filter((x) => platforms.includes(x));
    if (C.PLATFORMS[s.type] && !proof.length) throw new UserError(`Pick at least one platform for "${s.title}".`);
    let owner: number | null = null;
    if (s.key === "brief") owner = u.id;
    else if (s.type !== "approval") {
      const picked = f.optInt(`owner_${s.key}`, s.title);
      if (picked) {
        const a = await assignee(q, picked, branch.id);
        if (!s.roles.includes(a.role) && a.approval_tier < 2) throw new UserError(`${a.full_name} can't be assigned to "${s.title}".`);
        owner = a.id;
      }
    }
    const t = await insertTask(q, u, {
      ...base, parent_task_id: parent.id, predecessor_id: s.after ? ids[s.after] : null, stage_key: s.key, stage_type: s.type,
      step_order: depth[s.key], title: `${s.title}: ${b.name}`, status: s.after ? "locked" : "in_progress", assigned_to: owner,
      required_proof: proof, due_at: new Date(from + Math.round((days * depth[s.key]) / last) * DAY), // always 5:30 PM, close of day
    });
    ids[s.key] = t.id;
    if (s.key === "brief") briefTask = t;
  }
  await finish(q, u, briefTask); // the form just submitted is the brief, so step 1 is done

  if (auditId) {
    const [a] = await q(`SELECT * FROM market_audits WHERE id=$1`, [auditId]);
    if (!a || a.branch_id !== branch.id) throw new UserError("The linked audit belongs to a different branch.");
    if (a.linked_task_id) {
      const t = await lockTask(q, u, a.linked_task_id);
      if (C.OPEN.includes(t.status)) {
        await q(`UPDATE tasks SET output_note=$2 WHERE id=$1`, [t.id, `Launched as project "${b.name}"`]);
        await finish(q, u, t);
      }
    }
  }
  return { message: "Project created", redirect: `/projects/${p.id}` };
};

const editBrief: Op = async (q, u, f) => {
  needTier(u, 1, "edit briefs");
  const id = f.int("project_id", "Project");
  const [p] = await q(`SELECT * FROM projects WHERE id=$1 FOR UPDATE`, [id]);
  if (!p) throw new UserError("This project no longer exists.");
  needBranch(u, p.branch_id);
  if (p.status === "completed") throw new UserError("This project is closed, so its brief can't change.");
  const b = readBrief(f);
  await q(`UPDATE projects SET name=$2, goal=$3, offer=$4, insight=$5, brief_text=$6 WHERE id=$1`, [id, b.name, b.goal, b.offer, b.insight, b.brief_text]);
  // Step titles are "Step: project name".
  await q(`UPDATE tasks SET title = CASE WHEN stage_key='parent' THEN $2::text ELSE split_part(title, ': ', 1) || ': ' || $2::text END WHERE project_id=$1`, [id, b.name]);
  await log(q, u.id, "project", id, "Brief edited", "", { name: p.name, goal: p.goal, offer: p.offer, insight: p.insight, brief_text: p.brief_text }, b);
  const live = await q(
    `SELECT DISTINCT assigned_to FROM tasks WHERE project_id=$1 AND status IN ('ready','in_progress','changes_requested','blocked') AND stage_type<>'parent'`, [id]);
  for (const t of live) await notify(q, t.assigned_to, "BriefEdited", `Brief changed, check your work: ${b.name}`, `/projects/${id}`);
  return { message: "Brief saved. People working on it have been told" };
};

const createTask: Op = async (q, u, f) => {
  needTier(u, 1, "create tasks");
  const branch = await activeBranch(q, u, f.int("branch_id", "Branch"));
  const to = await assignee(q, f.int("assigned_to", "Owner"), branch.id);
  const meetingId = f.optInt("meeting_id", "Meeting");
  if (meetingId) {
    const [m] = await q(`SELECT branch_id FROM meetings WHERE id=$1`, [meetingId]);
    if (m?.branch_id !== branch.id) throw new UserError("The task and its meeting must be in the same branch.");
  }
  const priority = f.str("priority");
  if (priority) needTier(u, 2, "set or change task priority");
  const t = await insertTask(q, u, {
    branch_id: branch.id, stage_type: "note", title: f.req("title", "Task", 200), instructions: f.str("instructions"),
    assigned_to: to.id, status: "ready", due_at: f.ist("due_at", "Due date"), meeting_id: meetingId,
  });
  if (priority) await setPriorityOn(q, u, t, f.oneOf("priority", "Priority", C.PRIORITIES), f.req("reason", "A reason for the priority", 500));
  await notify(q, to.id, "Assigned", `Assigned to you: ${t.title}`, link(t.id));
  return { message: `Task created for ${to.full_name}` };
};

// ---------- meetings ----------
export const canRunMeeting = (u: User, m: Row) => u.approval_tier >= 1 || m.organizer_id === u.id || m.attendee_ids.includes(u.id);

const createMeeting: Op = async (q, u, f) => {
  needTier(u, 1, "schedule meetings");
  const branch = await activeBranch(q, u, f.int("branch_id", "Branch"));
  const taskId = f.optInt("task_id", "Task");
  if (taskId) {
    const t = await workableTask(q, u, f, ["meeting"]);
    if (t.branch_id !== branch.id) throw new UserError("The meeting must be in the task's branch.");
    if ((await q(`SELECT 1 FROM meetings WHERE task_id=$1`, [taskId])).length) throw new UserError("This task already has a meeting.");
  }
  const attendees = f.ints("attendee_ids");
  for (const a of attendees) await assignee(q, a, branch.id);
  const [m] = await q(
    `INSERT INTO meetings (branch_id, task_id, organizer_id, title, meeting_type, planned_at, attendee_ids) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [branch.id, taskId, u.id, f.req("title", "Title", 200), f.oneOf("meeting_type", "Type", C.MEETING_TYPES), f.ist("planned_at", "Date and time"), attendees]);
  await log(q, u.id, "meeting", m.id, "Scheduled");
  return { message: "Meeting scheduled", redirect: `/meetings/${m.id}` };
};

async function storeMeeting(q: Q, u: User, f: Input) {
  const [m] = await q(`SELECT * FROM meetings WHERE id=$1 FOR UPDATE`, [f.int("meeting_id", "Meeting")]);
  if (!m) throw new UserError("This meeting no longer exists.");
  needBranch(u, m.branch_id);
  if (!canRunMeeting(u, m)) throw new Denied("Only people in the meeting can update it.");
  if (m.status === "completed") throw new UserError("This meeting is closed.");
  const start = f.str("start_at") ? f.ist("start_at", "Start time") : null;
  const end = f.str("end_at") ? f.ist("end_at", "End time") : null;
  if (start && end && end <= start) throw new UserError("End time must be after the start time.");
  const mins = start && end ? Math.round((+end - +start) / 60000) : null;
  const mom = f.str("mom_notes", 20000);
  await q(`UPDATE meetings SET start_at=$2, end_at=$3, duration_mins=$4, mom_notes=$5 WHERE id=$1`, [m.id, start, end, mins, mom]);
  await log(q, u.id, "meeting", m.id, "Notes saved", "", { mom: m.mom_notes, start_at: m.start_at, end_at: m.end_at }, { mom, start_at: start, end_at: end });
  return { m, end, mins, mom };
}
const saveMeeting: Op = async (q, u, f) => {
  await storeMeeting(q, u, f);
  return { message: "Meeting saved" };
};
const closeMeeting: Op = async (q, u, f) => {
  const { m, end, mins, mom } = await storeMeeting(q, u, f);
  const missing = [!mins && "start and end time", !mom && "minutes (MOM)"].filter(Boolean);
  if (missing.length) throw new UserError(`Add ${missing.join(" and ")} before closing the meeting.`);
  // A closed meeting can't be edited, so catch date typos now.
  if (+end! > Date.now()) throw new UserError("End time can't be in the future.");
  if (mins! > 24 * 60) throw new UserError("A meeting can't be longer than 24 hours. Check the dates.");
  await q(`UPDATE meetings SET status='completed' WHERE id=$1`, [m.id]);
  await log(q, u.id, "meeting", m.id, "Closed", `${mins} min`);
  if (m.task_id) await finish(q, u, await lockTask(q, u, m.task_id));
  return { message: `Meeting closed: ${mins} min` };
};

// ---------- market audits ----------
export const canAudit = (u: User) => u.role === "analyst" || u.approval_tier >= 1;
const strategist = async (q: Q, branchId: number) => (await byTier(q, 1, branchId))[0]; // tier 1 is the strategist role
async function tellStrategy(q: Q, branchId: number, message: string, to: string) {
  const ids = new Set([(await strategist(q, branchId))?.id, ...(await byTier(q, 2, branchId)).map((x) => x.id)]);
  for (const id of ids) await notify(q, id ?? null, "DropOff", message, to);
}

const logAudit: Op = async (q, u, f) => {
  if (!canAudit(u)) throw new Denied("Only the market analyst and managers can log audits.");
  const branch = await activeBranch(q, u, f.int("branch_id", "Branch"));
  const taskId = f.optInt("task_id", "Task");
  if (taskId) {
    const t = await workableTask(q, u, f, ["audit"]);
    if (t.branch_id !== branch.id) throw new UserError("The finding must be in the audit task's branch.");
  }
  const flagged = f.bool("flagged");
  const dropoff = f.oneOf("dropoff", "Drop-off reason", C.DROPOFFS);
  const [a] = await q(
    `INSERT INTO market_audits (branch_id, task_id, logged_by, audit_date, activity, source_tag, dropoff, leads_checked, feedback, suggested_action, campaign_ref, flagged)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
    [branch.id, taskId, u.id, f.date("audit_date", "Date"), f.oneOf("activity", "Activity", C.ACTIVITIES), f.oneOf("source_tag", "Lead source", C.SOURCES),
      dropoff, f.int("leads_checked", "Leads checked", 0), f.req("feedback", "What you found"), f.str("suggested_action"), f.str("campaign_ref", 100), flagged]);
  await log(q, u.id, "audit", a.id, "Logged");
  if (flagged) await tellStrategy(q, branch.id, `Drop-off alert at ${branch.name}: ${dropoff}`, "/market");
  return { message: "Finding logged" };
};

const convertAudit: Op = async (q, u, f) => {
  if (!canAudit(u)) throw new Denied("Only the market analyst and managers can convert findings.");
  const [a] = await q(`SELECT a.*, b.name AS branch FROM market_audits a JOIN branches b ON b.id=a.branch_id WHERE a.id=$1 FOR UPDATE OF a`, [f.int("audit_id", "Finding")]);
  if (!a) throw new UserError("This finding no longer exists.");
  await activeBranch(q, u, a.branch_id);
  if (a.linked_task_id) return { message: "Already converted" };
  const s = await strategist(q, a.branch_id);
  const t = await insertTask(q, u, {
    branch_id: a.branch_id, stage_type: "note", audit_id: a.id, status: "ready", assigned_to: s?.id ?? null,
    title: `Respond to ${a.dropoff.toLowerCase()} drop-off at ${a.branch}`,
    instructions: `${a.source_tag} leads, ${a.leads_checked} checked.\n${a.feedback}${a.suggested_action ? `\n\nSuggested: ${a.suggested_action}` : ""}`,
    due_at: new Date(Date.now() + 86_400_000),
  });
  await q(`UPDATE market_audits SET linked_task_id=$2 WHERE id=$1`, [a.id, t.id]);
  await log(q, u.id, "audit", a.id, "Converted to task");
  await tellStrategy(q, a.branch_id, `Marketing task from a market audit: ${t.title}`, link(t.id));
  return { message: "Marketing task created" };
};

const saveSlot: Op = async (q, u, f) => {
  const plan = C.DAILY_PLAN[u.role];
  if (!plan) throw new Denied("You don't have a daily checklist.");
  const slot = f.int("slot", "Slot"), s = plan[slot - 1];
  if (!s) throw new UserError("That slot doesn't exist.");
  const note = s.noteRequired ? f.req("note", `A note for "${s.title}"`) : f.str("note");
  await q(`INSERT INTO daily_slots (user_id, slot_date, slot, note) VALUES ($1,$2,$3,$4)
           ON CONFLICT (user_id, slot_date, slot) DO UPDATE SET note=$4, done_at=now()`, [u.id, istDate(), slot, note]);
  return { message: `${s.title} done` };
};

// ---------- branches, vault, team ----------
const saveBranch: Op = async (q, u, f) => {
  needTier(u, 2, "manage branches");
  const id = f.optInt("branch_id", "Branch");
  if (id) needBranch(u, id);
  const v = [f.req("name", "Branch name", 120), f.req("city", "City / region", 120), f.oneOf("default_lang", "Language", Object.keys(C.LANGS)),
    f.optUrl("vault_url", "Drive link") || null, f.bool("is_active")];
  if ((await q(`SELECT 1 FROM branches WHERE lower(name)=lower($1) AND id<>$2`, [v[0], id ?? 0])).length) throw new UserError("A branch with this name already exists.");
  const [before] = id ? await q(`SELECT * FROM branches WHERE id=$1`, [id]) : [];
  const [b] = id
    ? await q(`UPDATE branches SET name=$1, city=$2, default_lang=$3, vault_url=$4, is_active=$5 WHERE id=$6 RETURNING *`, [...v, id])
    : await q(`INSERT INTO branches (name, city, default_lang, vault_url, is_active) VALUES ($1,$2,$3,$4,$5) RETURNING *`, v);
  if (!b) throw new UserError("This branch no longer exists.");
  await log(q, u.id, "branch", b.id, id ? "Edited" : "Created", "", before, b);
  return { message: "Branch saved", redirect: id ? undefined : `/branches/${b.id}` };
};

const addAsset: Op = async (q, u, f) => {
  needTier(u, 1, "add to the vault");
  const branch = await activeBranch(q, u, f.int("branch_id", "Branch"));
  const kind = f.oneOf("kind", "Type", C.ASSET_KINDS), label = f.req("label", "Name", 200);
  const value = C.TEXT_ASSETS.includes(kind) ? f.req("value", "Value") : f.url("value", "Link");
  if (CREDENTIAL.test(`${label} ${value}`))
    throw new UserError("This looks like a password or key. The whole team can read the vault, so keep it in a password manager.");
  await q(`INSERT INTO branch_assets (branch_id, kind, label, value, added_by) VALUES ($1,$2,$3,$4,$5)`, [branch.id, kind, label, value, u.id]);
  await log(q, u.id, "branch", branch.id, "Vault item added", `${kind}: ${label}`);
  return { message: "Added to the vault" };
};

const removeAsset: Op = async (q, u, f) => {
  needTier(u, 1, "remove from the vault");
  const [a] = await q(`SELECT * FROM branch_assets WHERE id=$1`, [f.int("asset_id", "Item")]);
  if (!a) throw new UserError("This item was already removed.");
  needBranch(u, a.branch_id);
  await q(`DELETE FROM branch_assets WHERE id=$1`, [a.id]);
  await log(q, u.id, "branch", a.branch_id, "Vault item removed", `${a.kind}: ${a.label}`, a);
  return { message: "Removed from the vault" };
};

const TIER_OF: Record<string, number> = { leader: 3, head: 2, strategist: 1 };
/** Basil manages everyone below him; only Mishal Sir can touch tier 2 and above. */
export const canManage = (u: User, target: Row) => u.approval_tier >= 3 || (u.approval_tier === 2 && target.approval_tier < 2);

const saveUser: Op = async (q, u, f) => {
  needTier(u, 2, "manage the team");
  const id = f.optInt("user_id", "Team member");
  const [old] = id ? await q(`SELECT * FROM users WHERE id=$1 FOR UPDATE`, [id]) : [];
  if (id && !old) throw new UserError("This person no longer exists.");
  if (old && !canManage(u, old)) throw new Denied("Only Mishal Sir can change this account.");
  const role = f.oneOf("role", "Role", Object.keys(C.ROLES)), tier = TIER_OF[role] ?? 0;
  if (!canManage(u, { approval_tier: tier })) throw new Denied("Only Mishal Sir can grant this role.");
  const active = f.bool("is_active");
  if (old && id === u.id && (!active || tier !== old.approval_tier)) throw new UserError("You can't deactivate or change the role of your own account.");
  if (old && !active && old.is_active) {
    const [{ n }] = await q(`SELECT count(*)::int n FROM tasks WHERE assigned_to=$1 AND status<>'completed' AND stage_type NOT IN ('parent','approval')`, [id]);
    if (n) throw new UserError(`Reassign their ${n} unfinished task${n > 1 ? "s" : ""} before deactivating this account.`);
  }
  const branches = f.bool("all_branches") ? null : f.ints("branch_ids");
  if (branches && !branches.length) throw new UserError("Give access to at least one branch.");
  const username = f.req("username", "Username", 40).toLowerCase();
  if (!/^[a-z0-9._-]+$/.test(username)) throw new UserError("Usernames can use letters, numbers, dots, dashes and underscores.");
  if ((await q(`SELECT 1 FROM users WHERE username=$1 AND id<>$2`, [username, id ?? 0])).length) throw new UserError("That username is taken.");
  const pw = f.str("password", 200);
  if (pw && pw.length < 10) throw new UserError("Temporary password must be at least 10 characters.");
  if (!old && !pw) throw new UserError("Temporary password is required.");
  const backups = f.ints("backup_ids").filter((x) => x !== id);
  const cols = {
    username, full_name: f.req("full_name", "Name", 100), role_title: f.req("role_title", "Job title", 100), role, approval_tier: tier,
    skills: f.str("skills", 300).split(",").map((s) => s.trim()).filter(Boolean), backup_ids: backups, branch_ids: branches, is_active: active,
    password_hash: pw ? hashPassword(pw) : old.password_hash, must_change_password: pw ? true : old.must_change_password,
  };
  const names = Object.keys(cols), v = Object.values(cols);
  const [r] = old
    ? await q(`UPDATE users SET ${names.map((c, i) => `${c}=$${i + 1}`).join(",")} WHERE id=$${names.length + 1} RETURNING id`, [...v, id])
    : await q(`INSERT INTO users (${names.join(",")}) VALUES (${names.map((_, i) => `$${i + 1}`).join(",")}) RETURNING id`, v);
  if (pw || !active) await q(`DELETE FROM sessions WHERE user_id=$1`, [r.id]);
  await log(q, u.id, "user", r.id, old ? "Account edited" : "Account created", pw ? "Temporary password set" : "",
    old && { role: old.role, active: old.is_active, branches: old.branch_ids, backups: old.backup_ids }, { role, active, branches, backups });
  return { message: "Account saved", redirect: old ? undefined : `/team/${r.id}` };
};

const changePassword: Op = async (q, u, f) => {
  const [me] = await q(`SELECT password_hash FROM users WHERE id=$1`, [u.id]);
  if (!checkPassword(f.req("current", "Current password", 200), me.password_hash)) throw new UserError("Current password is wrong.");
  const pw = f.req("next", "New password", 200);
  if (pw.length < 10) throw new UserError("New password must be at least 10 characters.");
  if (pw === f.str("current")) throw new UserError("Choose a password different from the current one.");
  await q(`UPDATE users SET password_hash=$2, must_change_password=false WHERE id=$1`, [u.id, hashPassword(pw)]);
  await q(`DELETE FROM sessions WHERE user_id=$1`, [u.id]); // signs out every device, in case one isn't theirs
  await log(q, u.id, "user", u.id, "Password changed");
  return { message: "Password changed. Sign in with the new one", redirect: "/login" };
};

const markRead: Op = async (q, u, f) => {
  await q(`UPDATE notifications SET is_read=true WHERE user_id=$1 AND ($2::int IS NULL OR id=$2)`, [u.id, f.optInt("notif_id", "Notification")]);
  return { message: "Marked as read" };
};

export const OPS = {
  startTask, blockTask, unblockTask, saveCopy, copyReady, submitVersion, approve, requestChanges, reopenCreative, completeTask, correctProof,
  scheduleShoot, startShoot, stopShoot, enterShootTime, completeShoot, reassign, handOver, setDue, setPriority, requestPriority, setFocus,
  toggleLeave, createProject, editBrief, createTask, createMeeting, saveMeeting, closeMeeting, logAudit, convertAudit, saveSlot,
  saveBranch, addAsset, removeAsset, saveUser, changePassword, markRead,
} satisfies Record<string, Op>;
export type OpName = keyof typeof OPS;

// ---------- time-based alerts ----------
/** Tier 1 load today: creatives waiting + creatives decided + meetings. $1 = today in IST. */
export const LEAD_LOAD = `
  SELECT u.id, u.full_name,
    (SELECT count(*) FROM tasks t WHERE t.approval_tier=1 AND t.status='pending_approval' AND (u.branch_ids IS NULL OR t.branch_id=ANY(u.branch_ids)))::int
    + (SELECT count(*) FROM approvals a WHERE a.approver_id=u.id AND (a.decided_at AT TIME ZONE 'Asia/Kolkata')::date=$1::text::date)::int
    + (SELECT count(*) FROM meetings m WHERE (m.organizer_id=u.id OR u.id=ANY(m.attendee_ids)) AND (m.planned_at AT TIME ZONE 'Asia/Kolkata')::date=$1::text::date)::int AS load
  FROM users u WHERE u.approval_tier=1 AND u.is_active`;

/**
 * Raises SLA and overload alerts, once each.
 * shortcut: runs when someone opens a page, so an alert waits for the next visit; call it from a scheduler once push/WhatsApp is added.
 */
export async function sweepAlerts(q: Q) {
  await q(
    `INSERT INTO notifications (user_id, trigger_type, message, link, dedupe_key)
     SELECT u.id, 'SLABreach', 'Waiting over ${C.SLA_HOURS} hours for approval: ' || t.title, '/tasks/' || t.id,
            'sla:' || t.id || ':' || extract(epoch FROM t.tier_since)::bigint || ':' || u.id
     FROM tasks t JOIN users u ON u.is_active AND u.approval_tier IN (t.approval_tier, 2) AND (u.branch_ids IS NULL OR t.branch_id=ANY(u.branch_ids))
     WHERE t.status='pending_approval' AND t.approval_tier IN (1,2) AND t.tier_since < now() - interval '${C.SLA_HOURS} hours'
     ON CONFLICT (dedupe_key) DO NOTHING`);
  await q(
    `INSERT INTO notifications (user_id, trigger_type, message, link, dedupe_key)
     SELECT h.id, 'Overload', s.full_name || ' has ' || s.load || ' approvals and meetings today (cap ${C.DAILY_CAP})', '/control',
            'load:' || s.id || ':' || $1::text || ':' || h.id
     FROM (${LEAD_LOAD}) s JOIN users h ON h.approval_tier=2 AND h.is_active
     WHERE s.load > ${C.DAILY_CAP} ON CONFLICT (dedupe_key) DO NOTHING`, [istDate()]);
}
