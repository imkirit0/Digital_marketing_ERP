// Every change to data goes through an operation in OPS. Each one checks permission and rules itself,
// so calling the endpoint directly gives no more power than the screens do.
import type { Db, Q, Row } from "./db";
import { Denied, Input, UserError, isHttps } from "./form";
import * as C from "./config";
import { checkPassword, hashPassword } from "./password";
import { fmtDate, fmtDateTime, istDate, istInput } from "./time";

export type User = {
  id: number; username: string; full_name: string; role_title: string; role: string;
  /** Access level for everything except the approval gates: 0 team, 1 lead, 2 manager, 3 executive. */
  approval_tier: number;
  skills: string[]; backup_ids: number[]; branch_ids: number[] | null; is_on_leave: boolean; is_active: boolean;
  must_change_password: boolean;
  /** v5.2 gate rights. Only these decide who may approve, never the access level. */
  can_scope_approve: boolean; can_creative_approve: boolean; can_override: boolean;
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

/** One alert to several people in a single query (each query is a network round trip to the database). */
const notifyMany = async (q: Q, ids: (number | null | undefined)[], trigger: string, message: string, link: string) => {
  const list = [...new Set(ids.filter((x): x is number => !!x))];
  if (list.length)
    await q(`INSERT INTO notifications (user_id, trigger_type, message, link) SELECT unnest($1::int[]), $2, $3, $4`, [list, trigger, message, link]);
};
/** Alerts everyone at the given access levels who can open the branch, in one query. */
const notifyTier = (q: Q, tiers: number[], branchId: number | null, trigger: string, message: string, link: string) =>
  q(`INSERT INTO notifications (user_id, trigger_type, message, link)
     SELECT id, $3, $4, $5 FROM users WHERE approval_tier=ANY($1::int[]) AND is_active AND ($2::int IS NULL OR branch_ids IS NULL OR $2=ANY(branch_ids))`,
    [tiers, branchId, trigger, message, link]);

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
/** People at an access level. Pass the branch whenever the news is about one, so nobody hears about work they can't open. */
const byTier = (q: Q, tier: number, branchId: number | null = null) =>
  q<User>(`SELECT * FROM users WHERE approval_tier=$1 AND is_active AND ($2::int IS NULL OR branch_ids IS NULL OR $2=ANY(branch_ids)) ORDER BY id`, [tier, branchId]);

type Cap = "can_scope_approve" | "can_creative_approve" | "can_override";
/** People holding a gate right who can open the branch. `cap` always comes from the code, never from input. */
const withCap = (q: Q, cap: Cap, branchId: number | null = null) =>
  q<User>(`SELECT * FROM users WHERE ${cap} AND is_active AND ($1::int IS NULL OR branch_ids IS NULL OR $1=ANY(branch_ids)) ORDER BY id`, [branchId]);

export const isApprover = (u: User) => u.can_scope_approve || u.can_creative_approve || u.can_override;

async function assignee(q: Q, id: number, branchId: number): Promise<User> {
  const [a] = await q<User>(`SELECT * FROM users WHERE id=$1 AND is_active`, [id]);
  if (!a) throw new UserError("Choose an active team member.");
  if (!canSeeBranch(a, branchId)) throw new UserError(`${a.full_name} doesn't have access to this branch.`);
  return a;
}

/** Locks the project, then the task, so two people finishing sibling tasks (or deciding one approval) can't race. */
async function lockTask(q: Q, u: User, id: number): Promise<Row> {
  // One round trip: the CTE takes the project lock first, then the task row is locked.
  const [t] = await q(
    `WITH p AS (SELECT 1 FROM projects WHERE id=(SELECT project_id FROM tasks WHERE id=$1) FOR UPDATE)
     SELECT t.* FROM tasks t WHERE t.id=$1 AND (SELECT count(*) FROM p) >= 0 FOR UPDATE OF t`, [id]);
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
  if (t.status === "pending_go_ahead") throw new UserError("This task is waiting for Basil's go-ahead. Work starts once it is given.");
  if (t.status === "rejected") throw new UserError("This task was not approved at Gate 1, so no work is due on it.");
  if (!C.OPEN.includes(t.status)) throw new UserError(`This task is ${C.STATUS[t.status].toLowerCase()}, so it can't be changed.`);
  if (!t.assigned_to) throw new UserError("This task has no owner. Assign it before starting work.");
  return t;
}
const project = async (q: Q, id: number | null) => (id ? (await q(`SELECT * FROM projects WHERE id=$1`, [id]))[0] : null);
const link = (id: number) => `/tasks/${id}`;
async function tellOwner(q: Q, t: Row, trigger: string, message: string) {
  if (t.assigned_to) await notify(q, t.assigned_to, trigger, message, link(t.id));
  else await notifyTier(q, [2], t.branch_id, "Unassigned", `Needs an owner: ${t.title}`, link(t.id));
}
async function tellCreator(q: Q, t: Row, u: User, message: string) {
  if (t.created_by_user_id !== u.id) await notify(q, t.created_by_user_id, "GateDecision", message, link(t.id));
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
    `UPDATE tasks SET status='completed', completed_at=now(), approval_tier=NULL, tier_since=NULL, gate=NULL, gate_since=NULL, forwarded_to='{}'
     WHERE id=$1 AND status<>'completed' RETURNING id`, [t.id]);
  if (!done.length) return;
  await log(q, u.id, "task", t.id, "Completed");
  // A step that was already done once and got sent back returns as a revision, not as new work.
  // Gate steps never unlock by themselves: Creative QA follows its creative, Go-ahead is opened by openScopeGate.
  const next = await q(
    `UPDATE tasks SET status = CASE WHEN revision_count>0 THEN 'changes_requested' ELSE 'ready' END
     WHERE predecessor_id=$1 AND status='locked' AND stage_type NOT IN ('approval','scope') RETURNING *`, [t.id]);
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

const CREDENTIAL = /pass\s*(word|wd|code|phrase)|\bpwd\b|\bpin\s*[:=]|api[ _-]?key|secret|\btoken\b|credential|:\/\/[^/\s]+:[^/\s]+@/i;

async function setPriorityOn(q: Q, u: User, t: Row, value: string, reason: string) {
  await q(`UPDATE tasks SET priority=$2 WHERE id=$1`, [t.id, value]);
  await log(q, u.id, "task", t.id, t.priority ? "Priority changed" : "Priority set", reason, { priority: t.priority }, { priority: value });
}

/** Column names come from the code below, never from input. The authenticated user is always the creator. */
async function insertTask(q: Q, u: User, v: Record<string, unknown>) {
  const cols = Object.keys(v);
  const [t] = await q(
    `INSERT INTO tasks (created_by_user_id, ${cols.join(",")}) VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(",")}) RETURNING *`,
    [u.id, ...Object.values(v)]);
  await log(q, u.id, "task", t.id, "Created");
  return t;
}

// ---------- gate log ----------
type GateEntry = {
  task_id: number; version_id?: number | null; gate_type: "scope" | "creative" | "override"; overridden_gate?: "scope" | "creative";
  decision: "approved" | "rejected" | "auto"; reject_reason_tag?: string; actor_id?: number; pending_with?: number | null;
  is_intervention?: boolean; note?: string;
};
const gateLog = (q: Q, e: GateEntry) =>
  q(`INSERT INTO gate_logs (task_id, version_id, gate_type, overridden_gate, decision, reject_reason_tag, actor_id, pending_with, is_intervention, note)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [e.task_id, e.version_id ?? null, e.gate_type, e.overridden_gate ?? null, e.decision, e.reject_reason_tag ?? null,
      e.actor_id ?? null, e.pending_with ?? null, e.is_intervention ?? false, e.note ?? ""]);

/** What a second, late reviewer is told: the first valid decision has already closed the item. */
async function alreadyDecided(q: Q, t: Row) {
  const [g] = await q(
    `SELECT g.*, u.full_name FROM gate_logs g LEFT JOIN users u ON u.id=g.actor_id WHERE g.task_id=$1 ORDER BY g.id DESC LIMIT 1`, [t.id]);
  if (!g) return "This is no longer waiting for a decision. Refresh to see where it is.";
  const what = g.decision === "auto" ? "Auto-Go-Ahead" : g.gate_type === "override" ? "urgent override" : g.decision;
  return `Already actioned: ${what} by ${g.full_name ?? "the system"} at ${fmtDateTime(g.decided_at)}. Refresh to see it.`;
}

/** Tells a gate's approvers. With nobody for the branch, the next level up hears instead, so nothing waits unseen. */
async function tellGate(q: Q, t: Row, gate: "scope" | "creative", message: string) {
  const send = (cap: Cap) => q(
    `INSERT INTO notifications (user_id, trigger_type, message, link)
     SELECT id, $2, $3, $4 FROM users WHERE ${cap} AND is_active AND (branch_ids IS NULL OR $1=ANY(branch_ids)) RETURNING 1`,
    [t.branch_id, gate === "scope" ? "PendingGoAhead" : "PendingApproval", message, link(t.id)]);
  if (!(await send(gate === "scope" ? "can_scope_approve" : "can_creative_approve")).length) await send(gate === "scope" ? "can_override" : "can_scope_approve");
}

// ---------- Gate 1: Scope / Go-Ahead ----------
type CreateOpts = { templateId?: number; autoGoAhead?: boolean };

/** Lets a one-off task, or a project's Go-ahead step, through Gate 1. */
async function passScope(q: Q, u: User, t: Row) {
  if (t.stage_type === "scope") return finish(q, u, t);
  const [fresh] = await q(`UPDATE tasks SET status='ready', gate=NULL, gate_since=NULL WHERE id=$1 RETURNING *`, [t.id]);
  await tellOwner(q, fresh, "Assigned", `Assigned to you: ${fresh.title}`);
}

/**
 * Puts new work in Basil's Gate 1 queue. It passes straight through only for a pre-approved routine (Auto-Go-Ahead),
 * or when its creator holds the right to decide Gate 1 (or to override it); each case is logged.
 */
async function openScopeGate(q: Q, u: User, t: Row, opts: CreateOpts): Promise<"pending" | "auto" | "approved"> {
  if (opts.autoGoAhead) {
    await q(`UPDATE tasks SET is_auto_go_ahead=true WHERE ${t.project_id ? "project_id" : "id"}=$1`, [t.project_id ?? t.id]);
    await gateLog(q, { task_id: t.id, gate_type: "scope", decision: "auto", note: `Pre-approved routine #${opts.templateId}` });
    await log(q, null, "task", t.id, "Auto-Go-Ahead", `Pre-approved routine #${opts.templateId}. Shown on Basil's dashboard.`);
    await passScope(q, u, t);
    return "auto";
  }
  if (u.can_scope_approve || u.can_override) {
    await gateLog(q, u.can_scope_approve
      ? { task_id: t.id, gate_type: "scope", decision: "approved", actor_id: u.id, note: "Created by the scope approver" }
      : { task_id: t.id, gate_type: "override", overridden_gate: "scope", decision: "approved", actor_id: u.id, note: "Created by Mishal Sir" });
    await log(q, u.id, "task", t.id, "Go-ahead given", "Created by an approver");
    await passScope(q, u, t);
    return "approved";
  }
  await q(`UPDATE tasks SET status='pending_go_ahead', gate='scope', gate_since=now() WHERE id=$1`, [t.id]);
  await tellGate(q, t, "scope", `Needs your go-ahead: ${t.title}`);
  return "pending";
}

async function pendingScope(q: Q, u: User, f: Input) {
  if (!u.can_scope_approve) throw new Denied("Only the scope approver (Basil) can decide Gate 1.");
  const t = await lockTask(q, u, f.int("task_id", "Task"));
  if (t.status !== "pending_go_ahead") throw new UserError(await alreadyDecided(q, t));
  return t;
}

const goAhead: Op = async (q, u, f) => {
  const t = await pendingScope(q, u, f);
  const note = f.str("note", 1000);
  const owner = f.optInt("assigned_to", "Owner");
  if (owner && t.stage_type !== "scope" && owner !== t.assigned_to) {
    const a = await assignee(q, owner, t.branch_id);
    const [prev] = await q(`SELECT full_name FROM users WHERE id=$1`, [t.assigned_to]);
    await q(`UPDATE tasks SET assigned_to=$2 WHERE id=$1`, [t.id, a.id]);
    await log(q, u.id, "task", t.id, "Reassigned", "Owner chosen at go-ahead", { owner: prev?.full_name ?? null }, { owner: a.full_name });
  }
  await gateLog(q, { task_id: t.id, gate_type: "scope", decision: "approved", actor_id: u.id, note });
  await log(q, u.id, "task", t.id, "Go-ahead given", note);
  await passScope(q, u, t);
  await tellCreator(q, t, u, `Go-ahead given: ${t.title}`);
  return { message: "Go-ahead given. Work can start" };
};

const rejectScope: Op = async (q, u, f) => {
  const t = await pendingScope(q, u, f);
  const tag = f.oneOf("reject_reason_tag", "Reason", C.GATE1_REASONS);
  const note = f.str("note", 2000);
  await gateLog(q, { task_id: t.id, gate_type: "scope", decision: "rejected", reject_reason_tag: tag, actor_id: u.id, note });
  await q(`UPDATE tasks SET status='rejected', gate=NULL, gate_since=NULL WHERE id=$1`, [t.id]);
  await log(q, u.id, "task", t.id, "Go-ahead refused", note ? `${tag}: ${note}` : tag);
  await tellCreator(q, t, u, `Not approved (${tag}): ${t.title}`);
  return { message: `Not approved: ${tag}. The creator has been told` };
};

/** CF-1: the creator, or a lead, fixes the brief and sends refused work back to Basil. */
const resubmitScope: Op = async (q, u, f) => {
  const t = await lockTask(q, u, f.int("task_id", "Task"));
  if (t.created_by_user_id !== u.id && u.approval_tier < 1) throw new Denied("Only the person who created this work, or a lead, can resubmit it.");
  if (t.status !== "rejected") throw new UserError("Only work that was not approved can be resubmitted.");
  const note = f.req("note", "What changed since it was refused", 2000);
  await q(`UPDATE tasks SET status='pending_go_ahead', gate='scope', gate_since=now() WHERE id=$1`, [t.id]);
  await log(q, u.id, "task", t.id, "Resubmitted for go-ahead", note);
  await tellGate(q, t, "scope", `Resubmitted for your go-ahead: ${t.title}`);
  return { message: "Sent back to Basil for the go-ahead" };
};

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
  // Remember where it was, so resuming doesn't turn "Changes requested" (with its feedback) into plain "In progress".
  await q(`UPDATE tasks SET status='blocked', blocked_from=status, blocked_reason=$2 WHERE id=$1`, [t.id, reason]);
  await log(q, u.id, "task", t.id, "Blocked", reason);
  await notifyTier(q, [2], t.branch_id, "Blocked", `Blocked: ${t.title}`, link(t.id));
  return { message: "Marked as blocked. Basil has been told" };
};

const unblockTask: Op = async (q, u, f) => {
  const t = await lockTask(q, u, f.int("task_id", "Task"));
  if (!canWorkOn(u, t)) throw new Denied("Only the person assigned to this task can do that.");
  if (t.status !== "blocked") throw new UserError("This task isn't blocked.");
  await q(`UPDATE tasks SET status=coalesce(blocked_from, 'in_progress'), blocked_from=NULL, blocked_reason=NULL WHERE id=$1`, [t.id]);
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

const latestVersion = async (q: Q, id: number) =>
  (await q(`SELECT * FROM creative_versions WHERE task_id=$1 ORDER BY version_no DESC LIMIT 1`, [id]))[0];

/** Puts a creative in the Gate 2 queue and keeps the visible Creative QA step in line with it. */
async function sendToCreativeQA(q: Q, t: Row) {
  await q(`UPDATE tasks SET status='pending_approval', gate='creative', gate_since=now(), forwarded_to='{}', approval_tier=NULL, tier_since=NULL WHERE id=$1`, [t.id]);
  const [qa] = await withCap(q, "can_creative_approve", t.branch_id);
  await q(`UPDATE tasks SET status='pending_approval', assigned_to=$2 WHERE predecessor_id=$1 AND stage_type='approval'`, [t.id, qa?.id ?? null]);
  await tellGate(q, t, "creative", `Waiting for your Creative QA: ${t.title}`);
}
const relockApproval = (q: Q, id: number) =>
  q(`UPDATE tasks SET status='locked', assigned_to=NULL, completed_at=NULL WHERE predecessor_id=$1 AND stage_type='approval'`, [id]);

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
  await q(`UPDATE tasks SET tamil_copy=$2, tamil_self_written=$3, final_approved_at=NULL WHERE id=$1`, [t.id, tamil, selfWritten]);
  await log(q, u.id, "task", t.id, `Submitted ${label}`);
  await sendToCreativeQA(q, t);
  return { message: `${label} sent to Creative QA` };
};

// ---------- Gate 2: Creative QA ----------
export type CreativeRole = "owner" | "forwarded" | "intervention";
/**
 * Who may decide a pending creative, and in what capacity:
 * the Creative QA approver herself; a reviewer it was forwarded or escalated to; or Basil stepping in (approve only).
 */
export function creativeRole(u: User, t: Row): CreativeRole | null {
  if (u.can_creative_approve) return "owner";
  if ((t.forwarded_to ?? []).includes(u.id)) return "forwarded";
  if (u.can_scope_approve) return "intervention";
  return null;
}

async function reviewable(q: Q, u: User, f: Input, allowed: CreativeRole[], denied: string) {
  const t = await lockTask(q, u, f.int("task_id", "Task"));
  if (!C.CREATIVE.includes(t.stage_type)) throw new UserError("Only creatives go through Creative QA.");
  const role = creativeRole(u, t);
  if (!role || !allowed.includes(role)) throw new Denied(denied);
  if (t.status !== "pending_approval" || t.gate !== "creative") throw new UserError(await alreadyDecided(q, t));
  const v = await latestVersion(q, t.id);
  if (v.id !== f.int("version_id", "Version"))
    throw new UserError("A newer version was submitted while you were reviewing. Refresh to see it before deciding.");
  return { t, v, role };
}
const qaFor = async (q: Q, t: Row) => (await withCap(q, "can_creative_approve", t.branch_id))[0]?.id ?? null;

/** FINAL APPROVED: the creative is done, its Creative QA step closes and publishing unlocks. */
async function finalApprove(q: Q, u: User, t: Row) {
  await q(`UPDATE tasks SET final_approved_at=now() WHERE id=$1`, [t.id]);
  await finish(q, u, t);
  const [step] = await q(`SELECT * FROM tasks WHERE predecessor_id=$1 AND stage_type='approval'`, [t.id]);
  if (step) await finish(q, u, step);
  if (t.assigned_to && t.assigned_to !== u.id) await notify(q, t.assigned_to, "FinalApproved", `Final approved: ${t.title}`, link(t.id));
}

const approve: Op = async (q, u, f) => {
  const { t, v, role } = await reviewable(q, u, f, ["owner", "forwarded", "intervention"],
    "Only Creative QA (Shehshadi), Basil, or a reviewer it was forwarded to can approve this creative.");
  if (t.tamil_self_written && !f.bool("tamil_checked")) throw new UserError("Confirm you checked the self-written Tamil copy before approving.");
  const qa = role === "owner" ? null : await qaFor(q, t);
  const note = f.str("note", 1000);
  await gateLog(q, { task_id: t.id, version_id: v.id, gate_type: "creative", decision: "approved", actor_id: u.id, pending_with: qa, is_intervention: role !== "owner", note });
  const how = role === "owner" ? "Creative QA" : role === "forwarded" ? "Decided as the reviewer it was forwarded to" : "Management intervention while pending with Creative QA";
  await log(q, u.id, "task", t.id, `Final approved ${v.label}`, note ? `${how}. ${note}` : how);
  await finalApprove(q, u, t);
  if (qa && qa !== u.id) await notify(q, qa, "Intervention", `${u.full_name} approved ${v.label} while it was with you: ${t.title}`, link(t.id));
  return { message: role === "intervention" ? "Approved through management intervention. Publishing is unlocked" : "Final approved. Publishing is unlocked" };
};

const requestChanges: Op = async (q, u, f) => {
  const { t, v, role } = await reviewable(q, u, f, ["owner", "forwarded"],
    "Only Creative QA (Shehshadi), or a reviewer it was forwarded to, can send a creative back.");
  const tag = f.oneOf("reject_reason_tag", "Reason", C.GATE2_REASONS);
  const note = f.req("note", "A note explaining the change", 2000);
  const qa = role === "owner" ? null : await qaFor(q, t);
  await gateLog(q, { task_id: t.id, version_id: v.id, gate_type: "creative", decision: "rejected", reject_reason_tag: tag, actor_id: u.id, pending_with: qa, is_intervention: role !== "owner", note });
  await log(q, u.id, "task", t.id, "Changes requested", `${tag}: ${note}`);
  await relockApproval(q, t.id);
  const p = await project(q, t.project_id);
  const [c] = tag === "Copy Fix" ? await q(`SELECT * FROM tasks WHERE project_id=$1 AND stage_type='copy'`, [p.id]) : [];
  // CF-2: copy problems go back to the writer; the creative reopens by itself once the copy is ready again.
  await q(`UPDATE tasks SET status=$2, gate=NULL, gate_since=NULL, forwarded_to='{}', revision_count=revision_count+1 WHERE id=$1`,
    [t.id, c ? "locked" : "changes_requested"]);
  if (c) {
    // Stages between copy and this creative (a video's shoot) are already done, so hang the unlock off the copy.
    await q(`UPDATE tasks SET predecessor_id=$2 WHERE id=$1`, [t.id, c.id]);
    await log(q, u.id, "task", c.id, "Changes requested", note);
    await sendBack(q, c.id, "ChangesNeeded", `Copy changes requested: ${c.title}`);
  }
  await notify(q, t.assigned_to, "ChangesNeeded", c ? `On hold for new copy: ${t.title}` : `Changes requested (${tag}): ${t.title}`, link(t.id));
  return { message: c ? "Sent back to the writer" : "Sent back for changes" };
};

/** People who can receive a forwarded approval: Basil (scope approver), Mishal Sir (executive override), or both. */
async function reviewersFor(q: Q, t: Row, to: string) {
  const ids = [
    ...(to !== "executive" ? await withCap(q, "can_scope_approve", t.branch_id) : []),
    ...(to !== "scope" ? await withCap(q, "can_override", t.branch_id) : []),
  ];
  return [...new Map(ids.map((x) => [x.id, x])).values()];
}
async function refer(q: Q, u: User, t: Row, v: Row, kind: "forward" | "escalate", to: User[], reason: string) {
  const ids = to.map((x) => x.id), names = to.map((x) => x.full_name).join(" and ");
  await q(`INSERT INTO gate_referrals (task_id, version_id, kind, from_user_id, to_user_ids, reason) VALUES ($1,$2,$3,$4,$5,$6)`,
    [t.id, v.id, kind, u.id, ids, reason]);
  await q(`UPDATE tasks SET forwarded_to=ARRAY(SELECT DISTINCT x FROM unnest(forwarded_to || $2::int[]) x ORDER BY x) WHERE id=$1`, [t.id, ids]);
  await log(q, u.id, "task", t.id, kind === "forward" ? "Forwarded for review" : "Escalated", `${v.label} to ${names}: ${reason}`);
  await notifyMany(q, ids, "Forwarded", `${u.full_name} ${kind === "forward" ? "forwarded" : "escalated"} ${v.label} for your review: ${t.title}`, link(t.id));
  return names;
}

/** 13.1: Shehshadi asks for management review. Gate 2 stays hers; the item is shown as forwarded with its reviewers. */
const forwardApproval: Op = async (q, u, f) => {
  const { t, v } = await reviewable(q, u, f, ["owner"], "Only Creative QA (Shehshadi) can forward an approval for review.");
  const to = f.oneOf("forward_to", "Send to", ["scope", "executive", "both"] as const);
  const reason = f.req("reason", "A reason or context note", 2000);
  const people = (await reviewersFor(q, t, to)).filter((x) => x.id !== u.id && !t.forwarded_to.includes(x.id));
  if (!people.length) throw new UserError(t.forwarded_to.length ? "It is already with them." : "Nobody in that role can open this branch.");
  const names = await refer(q, u, t, v, "forward", people, reason);
  return { message: `Forwarded to ${names}. You can still decide it yourself` };
};

/** 13.2: Basil, holding an approval forwarded to him, passes it up to Mishal Sir. */
const escalateApproval: Op = async (q, u, f) => {
  const { t, v } = await reviewable(q, u, f, ["forwarded"], "Only a reviewer the approval was forwarded to can escalate it.");
  if (!u.can_scope_approve) throw new Denied("Only Basil can escalate a forwarded approval to Mishal Sir.");
  const reason = f.req("reason", "A reason for escalating", 2000);
  const people = (await reviewersFor(q, t, "executive")).filter((x) => x.id !== u.id && !t.forwarded_to.includes(x.id));
  if (!people.length) throw new UserError("Mishal Sir already has this approval, or can't open this branch.");
  const names = await refer(q, u, t, v, "escalate", people, reason);
  return { message: `Escalated to ${names}` };
};

/** Mishal Sir's urgent sign-off: passes whichever gate is pending now. Always logged with gate_type override and a reason (CF-4). */
const overrideGate: Op = async (q, u, f) => {
  if (!u.can_override) throw new Denied("Only Mishal Sir can use the urgent override.");
  const t = await lockTask(q, u, f.int("task_id", "Task"));
  const reason = f.req("reason", "A reason for the urgent override", 500);
  if (t.status === "pending_go_ahead") {
    const [basil] = await withCap(q, "can_scope_approve", t.branch_id);
    await gateLog(q, { task_id: t.id, gate_type: "override", overridden_gate: "scope", decision: "approved", actor_id: u.id, pending_with: basil?.id ?? null, note: reason });
    await log(q, u.id, "task", t.id, "Urgent override", `Gate 1 go-ahead. ${reason}`);
    await passScope(q, u, t);
    if (basil) await notify(q, basil.id, "Override", `Mishal Sir gave the go-ahead by override: ${t.title}`, link(t.id));
    return { message: "Go-ahead given by urgent override" };
  }
  if (t.status === "pending_approval" && t.gate === "creative") {
    const v = await latestVersion(q, t.id);
    if (v.id !== f.int("version_id", "Version")) throw new UserError("A newer version was submitted. Refresh to see it before deciding.");
    const qa = await qaFor(q, t);
    await gateLog(q, { task_id: t.id, version_id: v.id, gate_type: "override", overridden_gate: "creative", decision: "approved", actor_id: u.id, pending_with: qa, note: reason });
    await log(q, u.id, "task", t.id, "Urgent override", `Creative QA for ${v.label}. ${reason}`);
    await finalApprove(q, u, t);
    if (qa) await notify(q, qa, "Override", `Mishal Sir signed off ${v.label} by override: ${t.title}`, link(t.id));
    return { message: "Final approved by urgent override. Publishing is unlocked" };
  }
  throw new UserError(await alreadyDecided(q, t));
};

const reopenCreative: Op = async (q, u, f) => {
  needTier(u, 2, "reopen an approved creative");
  const t = await lockTask(q, u, f.int("task_id", "Task"));
  if (!C.CREATIVE.includes(t.stage_type) || t.status !== "completed") throw new UserError("Only an approved creative can be reopened.");
  const reason = f.req("reason", "Reason", 500);
  const [a] = await q(`SELECT id FROM tasks WHERE predecessor_id=$1 AND stage_type='approval'`, [t.id]);
  const out = a ? await q(`SELECT status FROM tasks WHERE predecessor_id=$1`, [a.id]) : [];
  if (out.some((x) => x.status === "completed")) throw new UserError("This creative is already published, so it can't be reopened.");
  if (a) await q(`UPDATE tasks SET status='locked' WHERE predecessor_id=$1`, [a.id]);
  await relockApproval(q, t.id);
  await q(`UPDATE tasks SET final_approved_at=NULL WHERE id=$1`, [t.id]);
  await log(q, u.id, "task", t.id, "Approval revoked", reason);
  await sendBack(q, t.id, "ChangesNeeded", `Reopened for changes: ${t.title}`);
  return { message: "Reopened. It needs Creative QA again" };
};

// ---------- spot-check and comments ----------
/** Section 5: an informational flag for Basil (CF-3). It never blocks a gate or publishing. */
const setSpotCheck: Op = async (q, u, f) => {
  const t = await lockTask(q, u, f.int("task_id", "Task"));
  if (t.created_by_user_id !== u.id && u.approval_tier < 1) throw new Denied("Only the creator or a lead can flag work for Basil's spot-check.");
  const on = f.bool("spot_check_flag");
  await q(`UPDATE tasks SET spot_check_flag=$2 WHERE ${t.project_id ? "project_id" : "id"}=$1`, [t.project_id ?? t.id, on]);
  await log(q, u.id, "task", t.id, on ? "Flagged for Basil's spot-check" : "Spot-check flag removed");
  if (on) await tellSpotCheck(q, u, t.branch_id, t.title, link(t.id));
  return { message: on ? "Flagged for Basil's spot-check" : "Spot-check flag removed" };
};

async function tellSpotCheck(q: Q, u: User, branchId: number, title: string, to: string) {
  await q(`INSERT INTO notifications (user_id, trigger_type, message, link)
           SELECT id, 'SpotCheck', $3, $4 FROM users WHERE can_scope_approve AND is_active AND id<>$2 AND (branch_ids IS NULL OR $1=ANY(branch_ids))`,
    [branchId, u.id, `Flagged for your spot-check: ${title}`, to]);
}

/** Shehshadi, Basil and Mishal Sir (and other leads) start discussions; anyone who can open the task may reply. */
export const canStartDiscussion = (u: User) => u.approval_tier >= 1 || isApprover(u);

const addComment: Op = async (q, u, f) => {
  const [t] = await q(`SELECT * FROM tasks WHERE id=$1`, [f.int("task_id", "Task")]);
  if (!t || t.stage_type === "parent") throw new UserError("This task no longer exists.");
  needBranch(u, t.branch_id);
  const parentId = f.optInt("parent_comment_id", "Comment");
  let root: Row | null = null;
  if (parentId) {
    const [c] = await q(`SELECT * FROM task_comments WHERE id=$1 AND task_id=$2`, [parentId, t.id]);
    if (!c) throw new UserError("That comment isn't on this task.");
    // One level of threading: a reply to a reply joins the same thread.
    root = c.parent_comment_id ? (await q(`SELECT * FROM task_comments WHERE id=$1`, [c.parent_comment_id]))[0] : c;
  } else if (!canStartDiscussion(u)) throw new Denied("Only Shehshadi, Basil and Mishal Sir can start a discussion. You can reply to one.");
  const text = f.req("comment_text", "Comment", 5000);
  const refers = f.str("refers_to") ? f.oneOf("refers_to", "Refers to", Object.keys(C.COMMENT_REFERS)) : null;
  // Feedback on a creative stays tied to the exact version it was written about.
  const v = C.CREATIVE.includes(t.stage_type) ? await latestVersion(q, t.id) : null;
  const [c] = await q(
    `INSERT INTO task_comments (task_id, parent_comment_id, author_user_id, comment_text, refers_to, version_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [t.id, root?.id ?? null, u.id, text, refers, v?.id ?? null]);
  await log(q, u.id, "task", t.id, root ? "Replied to a comment" : "Commented", text.length > 160 ? `${text.slice(0, 160)}…` : text);
  const thread = root ? (await q(`SELECT DISTINCT author_user_id id FROM task_comments WHERE id=$1 OR parent_comment_id=$1`, [root.id])).map((r) => r.id) : [];
  const reviewers = t.gate === "creative" ? (await withCap(q, "can_creative_approve", t.branch_id)).map((x) => x.id) : [];
  const to = [t.assigned_to, t.created_by_user_id, ...thread, ...reviewers, ...(t.forwarded_to ?? [])].filter((x) => x && x !== u.id);
  await notifyMany(q, to, "Comment", `${u.full_name} ${root ? "replied" : "commented"} on ${t.title}`, `${link(t.id)}#c${c.id}`);
  return { message: root ? "Reply posted" : "Comment posted" };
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
  if (C.AUTOMATIC.includes(t.stage_type)) throw new UserError("This step is managed automatically.");
  if (t.assigned_to === to.id) throw new UserError(`${to.full_name} already has this task.`);
  await noRunningTimer(q, t.id);
  const [prev] = await q(`SELECT full_name FROM users WHERE id=$1`, [t.assigned_to]);
  await q(`UPDATE tasks SET assigned_to=$2, focus_date=NULL WHERE id=$1`, [t.id, to.id]);
  await q(`UPDATE shoot_logs SET shooter_id=$2 WHERE task_id=$1 AND status='scheduled'`, [t.id, to.id]);
  await log(q, u.id, "task", t.id, "Reassigned", reason, { owner: prev?.full_name ?? null }, { owner: to.full_name });
  if (!["locked", "pending_go_ahead", "rejected"].includes(t.status)) await notify(q, to.id, "Assigned", `Assigned to you: ${t.title}`, link(t.id));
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
  if (t.status === "completed") throw new UserError("This task is completed, so its due date can't change.");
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
  await notifyTier(q, [2, 3], t.branch_id, "PriorityRequest", `${u.full_name} asks for ${value} on ${t.title}: ${reason}`, link(t.id));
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
  if (id !== u.id) {
    needTier(u, 2, "change someone else's leave");
    const [target] = await q(`SELECT approval_tier FROM users WHERE id=$1`, [id]);
    if (target && !canManage(u, target)) throw new Denied("Only Mishal Sir can change this person's leave.");
  }
  const [r] = await q(`UPDATE users SET is_on_leave = NOT is_on_leave WHERE id=$1 RETURNING full_name, is_on_leave`, [id]);
  if (!r) throw new UserError("Choose a valid team member.");
  await log(q, u.id, "user", id, r.is_on_leave ? "Leave started" : "Back from leave");
  if (!r.is_on_leave) return { message: "Marked as available" };
  const [{ n }] = await q(
    `SELECT count(*)::int n FROM tasks WHERE assigned_to=$1 AND status NOT IN ('completed','locked','rejected') AND stage_type <> ALL($2::text[])`, [id, C.AUTOMATIC]);
  if (n) await notifyTier(q, [2], null, "Leave", `${r.full_name} is on leave with ${n} open task${n > 1 ? "s" : ""}`, `/team/${id}`);
  return { message: "Marked as on leave", redirect: n ? `/team/${id}` : undefined };
};

// ---------- projects and one-off tasks (open to every active team member) ----------
const readBrief = (f: Input) => ({
  name: f.req("name", "Project name", 200),
  goal: f.req("goal", "Goal", 1000),
  offer: f.str("offer", 1000),
  insight: f.str("insight", 3000),
  brief_text: f.req("brief_text", "Brief", 10000),
});
type Created = Result & { rootId: number };

async function createProjectCore(q: Q, u: User, f: Input, opts: CreateOpts = {}): Promise<Created> {
  const branch = await activeBranch(q, u, f.int("branch_id", "Branch"));
  const b = readBrief(f);
  const source = f.oneOf("source_tag", "Source tag", C.TASK_SOURCES);
  const type = f.oneOf("workflow_type", "Workflow", Object.keys(C.WORKFLOWS));
  const language = f.oneOf("language", "Language", Object.keys(C.LANGS));
  const start = f.date("start_date", "Start date"), end = f.date("end_date", "End date");
  if (end < start) throw new UserError("End date can't be before the start date.");
  const metaAd = type === "campaign" || (type === "video" && f.bool("requires_meta_ad"));
  const spot = f.bool("spot_check_flag");
  const platforms = f.list("platforms");
  const auditId = f.optInt("audit_id", "Audit");
  const [audit] = auditId ? await q(`SELECT * FROM market_audits WHERE id=$1`, [auditId]) : [];
  if (auditId && !audit) throw new UserError("The market finding this project was started from no longer exists.");
  if (audit && audit.branch_id !== branch.id) throw new UserError("The linked market finding belongs to a different branch.");

  // needs_final_signoff is a v5.1 column; Creative QA is now the single sign-off, so it is always false.
  const [p] = await q(
    `INSERT INTO projects (branch_id,name,workflow_type,goal,offer,insight,brief_text,language,requires_meta_ad,needs_final_signoff,start_date,end_date,created_by,source_audit_id,source_tag)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,false,$10,$11,$12,$13,$14) RETURNING *`,
    [branch.id, b.name, type, b.goal, b.offer, b.insight, b.brief_text, language, metaAd, start, end, u.id, auditId, source]);
  await log(q, u.id, "project", p.id, "Created", `Source: ${source}`);
  const base = { project_id: p.id, branch_id: branch.id, requires_meta_ad: metaAd, source_tag: source, spot_check_flag: spot, template_id: opts.templateId ?? null };
  const parent = await insertTask(q, u, { ...base, stage_key: "parent", stage_type: "parent", step_order: 0, title: b.name, status: "in_progress", assigned_to: u.id });

  // A posting step whose platforms are all unticked is left out (a poster that doesn't go on Google Business Profile
  // gets no directory step), but the work must still go live somewhere.
  const all = C.stagesFor(type, metaAd);
  const stages = all.filter((s) => !C.PLATFORMS[s.type] || C.PLATFORMS[s.type].some((x) => platforms.includes(x)));
  if (all.some((s) => C.PUBLISHING.includes(s.type)) && !stages.some((s) => C.PUBLISHING.includes(s.type)))
    throw new UserError("Pick at least one platform where this goes live.");
  const depth: Record<string, number> = {};
  for (const s of stages) depth[s.key] = s.after ? depth[s.after] + 1 : 1;
  const last = Math.max(...Object.values(depth));
  const DAY = 86_400_000;
  const from = +new Date(`${start}T17:30:00+05:30`), days = (+new Date(end) - +new Date(start)) / DAY;
  const ids: Record<string, number> = {};
  const [basil] = await withCap(q, "can_scope_approve", branch.id);
  let briefTask: Row, scopeTask: Row;
  for (const s of stages) {
    const proof = (C.PLATFORMS[s.type] ?? []).filter((x) => platforms.includes(x));
    let owner: number | null = null;
    if (s.key === "brief") owner = u.id;
    else if (s.type === "scope") owner = basil?.id ?? null; // shown as the step's owner; the gate itself checks the right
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
    if (s.type === "scope") scopeTask = t;
  }
  await finish(q, u, briefTask!); // the form just submitted is the brief, so step 1 is done
  const outcome = await openScopeGate(q, u, scopeTask!, opts);

  if (audit) {
    if (audit.linked_task_id) {
      const t = await lockTask(q, u, audit.linked_task_id);
      if (C.OPEN.includes(t.status) || t.status === "pending_go_ahead") {
        await q(`UPDATE tasks SET output_note=$2 WHERE id=$1`, [t.id, `Launched as project "${b.name}"`]);
        await finish(q, u, t);
      }
    }
  }
  if (spot) await tellSpotCheck(q, u, branch.id, b.name, `/projects/${p.id}`);
  if (!opts.templateId) await saveTemplate(q, u, f, "project", branch.id, b.name, parent.id);
  const msg = outcome === "pending" ? "Project created. Work starts once Basil gives the go-ahead" : "Project created";
  return { message: msg, redirect: `/projects/${p.id}`, rootId: parent.id };
}
const createProject: Op = (q, u, f) => createProjectCore(q, u, f);

/** CF-1: the creator or a lead edits the brief; refused work is then resubmitted from its Go-ahead step. */
const editBrief: Op = async (q, u, f) => {
  const id = f.int("project_id", "Project");
  const [p] = await q(`SELECT * FROM projects WHERE id=$1 FOR UPDATE`, [id]);
  if (!p) throw new UserError("This project no longer exists.");
  needBranch(u, p.branch_id);
  if (p.created_by !== u.id && u.approval_tier < 1) throw new Denied("Only the person who created this project, or a lead, can edit its brief.");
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

async function createTaskCore(q: Q, u: User, f: Input, opts: CreateOpts = {}): Promise<Created> {
  const branch = await activeBranch(q, u, f.int("branch_id", "Branch"));
  const brief = f.req("instructions", "Brief", 10000);
  const source = f.oneOf("source_tag", "Source tag", C.TASK_SOURCES);
  const title = f.req("title", "Task title", 200);
  const ownerId = f.optInt("assigned_to", "Owner");
  const to = ownerId ? await assignee(q, ownerId, branch.id) : null;
  const meetingId = f.optInt("meeting_id", "Meeting");
  if (meetingId) {
    const [m] = await q(`SELECT branch_id FROM meetings WHERE id=$1`, [meetingId]);
    if (m?.branch_id !== branch.id) throw new UserError("The task and its meeting must be in the same branch.");
  }
  const priority = f.str("priority");
  if (priority) needTier(u, 2, "set or change task priority");
  const spot = f.bool("spot_check_flag");
  const t = await insertTask(q, u, {
    branch_id: branch.id, stage_type: "note", title, instructions: brief, source_tag: source, assigned_to: to?.id ?? null,
    status: "pending_go_ahead", gate: "scope", gate_since: new Date(), due_at: f.ist("due_at", "Due date"), meeting_id: meetingId,
    spot_check_flag: spot, template_id: opts.templateId ?? null,
  });
  if (priority) await setPriorityOn(q, u, t, f.oneOf("priority", "Priority", C.PRIORITIES), f.req("reason", "A reason for the priority", 500));
  const outcome = await openScopeGate(q, u, t, opts);
  if (spot) await tellSpotCheck(q, u, branch.id, title, link(t.id));
  if (!opts.templateId) await saveTemplate(q, u, f, "task", branch.id, title, t.id);
  const who = to ? ` for ${to.full_name}` : "";
  return { message: outcome === "pending" ? `Task created${who}. It starts once Basil gives the go-ahead` : `Task created${who}`, rootId: t.id };
}
const createTask: Op = (q, u, f) => createTaskCore(q, u, f);

/** A one-off task's title, brief and source: changeable by its creator or a lead until it is done. */
const editTask: Op = async (q, u, f) => {
  const t = await lockTask(q, u, f.int("task_id", "Task"));
  if (t.project_id) throw new UserError("Project steps follow the project brief. Edit the brief instead.");
  if (t.created_by_user_id !== u.id && u.approval_tier < 1) throw new Denied("Only the person who created this task, or a lead, can edit it.");
  if (t.status === "completed") throw new UserError("Completed tasks can't be edited.");
  const next = { title: f.req("title", "Task title", 200), instructions: f.req("instructions", "Brief", 10000), source_tag: f.oneOf("source_tag", "Source tag", C.TASK_SOURCES) };
  await q(`UPDATE tasks SET title=$2, instructions=$3, source_tag=$4 WHERE id=$1`, [t.id, next.title, next.instructions, next.source_tag]);
  await log(q, u.id, "task", t.id, "Brief edited", "", { title: t.title, instructions: t.instructions, source_tag: t.source_tag }, next);
  if (t.assigned_to && C.OPEN.includes(t.status)) await notify(q, t.assigned_to, "BriefEdited", `Brief changed, check your work: ${next.title}`, link(t.id));
  return { message: "Task saved" };
};

// ---------- recurring templates and Auto-Go-Ahead ----------
/** Fields a template does not replay: dates are worked out for each run, and links to one-time records don't repeat. */
const REPLAY_SKIP = ["op", "repeat", "run_day", "auto_go_ahead", "due_at", "start_date", "end_date", "audit_id", "meeting_id", "priority", "reason"];
const addDays = (date: string, n: number) => new Date(+new Date(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((+new Date(`${b}T00:00:00Z`) - +new Date(`${a}T00:00:00Z`)) / 86_400_000);

/** Saves the submitted form as a routine when "Repeat" was chosen. The work just created is today's run. */
async function saveTemplate(q: Q, u: User, f: Input, kind: "task" | "project", branchId: number, title: string, rootId: number) {
  const freq = f.str("repeat");
  if (!freq) return;
  if (!C.FREQUENCIES[freq]) throw new UserError("Choose a valid repeat.");
  const runDay = freq === "daily" ? null : f.int("run_day", freq === "weekly" ? "Day of the week" : "Day of the month");
  if (runDay !== null && runDay > (freq === "weekly" ? 7 : 28))
    throw new UserError(freq === "weekly" ? "Choose a day of the week." : "Choose a day from 1 to 28, so every month has it.");
  const today = istDate();
  const payload = f.entries(REPLAY_SKIP);
  if (kind === "task") {
    const due = f.ist("due_at", "Due date");
    payload.__due_days = [String(Math.max(0, daysBetween(today, istDate(due))))];
    payload.__due_time = [istInput(due).slice(11)];
  } else payload.__duration_days = [String(daysBetween(f.date("start_date", "Start date"), f.date("end_date", "End date")))];
  const auto = u.can_scope_approve && f.bool("auto_go_ahead");
  const [tpl] = await q(
    `INSERT INTO task_templates (branch_id, kind, title, payload, frequency, run_day, auto_go_ahead, pre_approved_by, pre_approved_at, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [branchId, kind, title, JSON.stringify(payload), freq, runDay, auto, auto ? u.id : null, auto ? new Date() : null, u.id]);
  await q(`INSERT INTO template_runs (template_id, run_date, task_id) VALUES ($1,$2,$3)`, [tpl.id, today, rootId]);
  await q(`UPDATE tasks SET template_id=$2 WHERE id=$1 OR parent_task_id=$1`, [rootId, tpl.id]);
  await log(q, u.id, "template", tpl.id, "Created", `${C.FREQUENCIES[freq]}${auto ? ", Auto-Go-Ahead pre-approved" : ""}`);
}

async function createFromTemplate(q: Q, creator: User, tpl: Row, runDate: string, auto: boolean) {
  const p = tpl.payload as Record<string, string[]>;
  const data: Record<string, unknown> = Object.fromEntries(Object.entries(p).filter(([k]) => !k.startsWith("__")));
  const stamp = ` · ${fmtDate(runDate)}`;
  if (tpl.kind === "task") {
    data.title = `${p.title?.[0] ?? tpl.title}${stamp}`;
    data.due_at = `${addDays(runDate, Number(p.__due_days?.[0] ?? 0))}T${p.__due_time?.[0] ?? "17:30"}`;
  } else {
    data.name = `${p.name?.[0] ?? tpl.title}${stamp}`;
    data.start_date = runDate;
    data.end_date = addDays(runDate, Number(p.__duration_days?.[0] ?? 0));
  }
  const opts = { templateId: tpl.id, autoGoAhead: auto };
  const made = tpl.kind === "task" ? await createTaskCore(q, creator, Input.from(data), opts) : await createProjectCore(q, creator, Input.from(data), opts);
  return made.rootId;
}

/** Section 4: Auto-Go-Ahead is a pre-approval of the routine, recorded with who gave it and when (CF-7). */
const setAutoGoAhead: Op = async (q, u, f) => {
  if (!u.can_scope_approve) throw new Denied("Only the scope approver (Basil) can pre-approve a routine for Auto-Go-Ahead.");
  const [tpl] = await q(`SELECT * FROM task_templates WHERE id=$1 FOR UPDATE`, [f.int("template_id", "Routine")]);
  if (!tpl) throw new UserError("This routine no longer exists.");
  needBranch(u, tpl.branch_id);
  const on = f.bool("auto_go_ahead");
  await q(`UPDATE task_templates SET auto_go_ahead=$2, pre_approved_by=$3, pre_approved_at=$4 WHERE id=$1`, [tpl.id, on, on ? u.id : null, on ? new Date() : null]);
  await log(q, u.id, "template", tpl.id, on ? "Auto-Go-Ahead pre-approved" : "Auto-Go-Ahead switched off");
  return { message: on ? "Pre-approved. Future runs skip the go-ahead wait" : "Auto-Go-Ahead off. Future runs wait for your go-ahead" };
};

const toggleTemplate: Op = async (q, u, f) => {
  const [tpl] = await q(`SELECT * FROM task_templates WHERE id=$1 FOR UPDATE`, [f.int("template_id", "Routine")]);
  if (!tpl) throw new UserError("This routine no longer exists.");
  needBranch(u, tpl.branch_id);
  if (tpl.created_by !== u.id && u.approval_tier < 2 && !u.can_scope_approve) throw new Denied("Only the person who set up this routine, or Basil, can pause it.");
  await q(`UPDATE task_templates SET is_active=NOT is_active, last_error=NULL WHERE id=$1`, [tpl.id]);
  await log(q, u.id, "template", tpl.id, tpl.is_active ? "Paused" : "Resumed");
  return { message: tpl.is_active ? "Routine paused" : "Routine resumed" };
};

/** One run of a routine for one IST day. Claims the day first, so it can never create the work twice. Returns the new root task. */
export async function runTemplate(q: Q, tpl: Row, day: string): Promise<number | null> {
  if (!(await q(`INSERT INTO template_runs (template_id, run_date) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING 1`, [tpl.id, day])).length) return null;
  const [creator] = await q<User>(`SELECT * FROM users WHERE id=$1 AND is_active`, [tpl.created_by]);
  if (!creator) throw new UserError("The person who set up this routine is no longer active.");
  // Eligible only while the pre-approval came from someone who still holds the Gate 1 right.
  const eligible = tpl.auto_go_ahead && (await q(`SELECT 1 FROM users WHERE id=$1 AND is_active AND can_scope_approve`, [tpl.pre_approved_by])).length > 0;
  const rootId = await createFromTemplate(q, creator, tpl, day, eligible);
  await q(`UPDATE template_runs SET task_id=$3 WHERE template_id=$1 AND run_date=$2`, [tpl.id, day, rootId]);
  await q(`UPDATE task_templates SET last_error=NULL WHERE id=$1`, [tpl.id]);
  return rootId;
}

/**
 * Creates today's work for every routine that is due, once per IST day.
 * shortcut: runs when someone opens a page, so a day nobody signs in is skipped; call it from a scheduler for exact timing.
 */
export async function runRecurring(db: Db, today = istDate()) {
  const due = await db.q(
    `SELECT t.* FROM task_templates t WHERE t.is_active AND (
       (t.frequency='daily' AND extract(isodow FROM $1::date) < 7)
       OR (t.frequency='weekly' AND t.run_day = extract(isodow FROM $1::date))
       OR (t.frequency='monthly' AND t.run_day = extract(day FROM $1::date)))
     AND NOT EXISTS (SELECT 1 FROM template_runs r WHERE r.template_id=t.id AND r.run_date=$1::date) ORDER BY t.id`, [today]);
  for (const tpl of due) {
    let error = "";
    try {
      await db.tx((q) => runTemplate(q, tpl, today));
    } catch (e) {
      if (!(e instanceof UserError)) console.error(`Routine ${tpl.id} failed`, e);
      error = e instanceof UserError ? e.message : "Something went wrong while creating it.";
    }
    if (error)
      await db.tx(async (q) => {
        if (!(await q(`INSERT INTO template_runs (template_id, run_date, error) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING 1`, [tpl.id, today, error])).length) return;
        await q(`UPDATE task_templates SET last_error=$2 WHERE id=$1`, [tpl.id, error]);
        for (const id of new Set([tpl.created_by, ...(await byTier(q, 2, tpl.branch_id)).map((x) => x.id)]))
          await notify(q, id, "Routine", `Routine "${tpl.title}" couldn't run today: ${error}`, "/routines", `tpl:${tpl.id}:${today}:${id}`);
      });
  }
}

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
const strategist = async (q: Q, branchId: number) => (await byTier(q, 1, branchId))[0]; // access level 1 is the strategist role
async function tellStrategy(q: Q, branchId: number, message: string, to: string) {
  await notifyMany(q, [(await strategist(q, branchId))?.id, ...(await byTier(q, 2, branchId)).map((x) => x.id)], "DropOff", message, to);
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
    branch_id: a.branch_id, stage_type: "note", audit_id: a.id, status: "pending_go_ahead", gate: "scope", gate_since: new Date(),
    assigned_to: s?.id ?? null, source_tag: "Market audit",
    title: `Respond to ${a.dropoff.toLowerCase()} drop-off at ${a.branch}`,
    instructions: `${a.source_tag} leads, ${a.leads_checked} checked.\n${a.feedback}${a.suggested_action ? `\n\nSuggested: ${a.suggested_action}` : ""}`,
    due_at: new Date(Date.now() + 86_400_000),
  });
  await q(`UPDATE market_audits SET linked_task_id=$2 WHERE id=$1`, [a.id, t.id]);
  await log(q, u.id, "audit", a.id, "Converted to task");
  const outcome = await openScopeGate(q, u, t, {});
  await tellStrategy(q, a.branch_id, `Marketing task from a market audit: ${t.title}`, link(t.id));
  return { message: outcome === "pending" ? "Marketing task created. It waits for Basil's go-ahead" : "Marketing task created" };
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
/** Basil manages everyone below him; only Mishal Sir can touch level 2 and above. */
export const canManage = (u: User, target: Row) => u.approval_tier >= 3 || (u.approval_tier === 2 && target.approval_tier < 2);
const CAPS = ["can_scope_approve", "can_creative_approve", "can_override"] as const;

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
    const [{ n }] = await q(`SELECT count(*)::int n FROM tasks WHERE assigned_to=$1 AND status<>'completed' AND stage_type <> ALL($2::text[])`, [id, C.AUTOMATIC]);
    if (n) throw new UserError(`Reassign their ${n} unfinished task${n > 1 ? "s" : ""} before deactivating this account.`);
  }
  // Gate rights are granted by Mishal Sir only; anyone else saving the account keeps them as they were.
  const caps = Object.fromEntries(CAPS.map((c) => [c, u.approval_tier >= 3 ? f.bool(c) : Boolean(old?.[c])]));
  if (old && id === u.id && old.can_override && !caps.can_override) throw new UserError("You can't remove your own override right.");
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
    password_hash: pw ? hashPassword(pw) : old.password_hash, must_change_password: pw ? true : old.must_change_password, ...caps,
  };
  const names = Object.keys(cols), v = Object.values(cols);
  const [r] = old
    ? await q(`UPDATE users SET ${names.map((c, i) => `${c}=$${i + 1}`).join(",")} WHERE id=$${names.length + 1} RETURNING id`, [...v, id])
    : await q(`INSERT INTO users (${names.join(",")}) VALUES (${names.map((_, i) => `$${i + 1}`).join(",")}) RETURNING id`, v);
  if (pw || !active) await q(`DELETE FROM sessions WHERE user_id=$1`, [r.id]);
  await log(q, u.id, "user", r.id, old ? "Account edited" : "Account created", pw ? "Temporary password set" : "",
    old && { role: old.role, active: old.is_active, branches: old.branch_ids, backups: old.backup_ids, ...Object.fromEntries(CAPS.map((c) => [c, old[c]])) },
    { role, active, branches, backups, ...caps });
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
  startTask, blockTask, unblockTask, saveCopy, copyReady, submitVersion,
  goAhead, rejectScope, resubmitScope, approve, requestChanges, forwardApproval, escalateApproval, overrideGate, reopenCreative,
  setSpotCheck, addComment, completeTask, correctProof,
  scheduleShoot, startShoot, stopShoot, enterShootTime, completeShoot, reassign, handOver, setDue, setPriority, requestPriority, setFocus,
  toggleLeave, createProject, editBrief, createTask, editTask, setAutoGoAhead, toggleTemplate,
  createMeeting, saveMeeting, closeMeeting, logAudit, convertAudit, saveSlot,
  saveBranch, addAsset, removeAsset, saveUser, changePassword, markRead,
} satisfies Record<string, Op>;
export type OpName = keyof typeof OPS;

// ---------- time-based alerts ----------
/** Creative QA load today: creatives waiting + creatives decided + meetings. $1 = today in IST. */
export const LEAD_LOAD = `
  SELECT u.id, u.full_name,
    (SELECT count(*) FROM tasks t WHERE t.gate='creative' AND (u.branch_ids IS NULL OR t.branch_id=ANY(u.branch_ids)))::int
    + (SELECT count(*) FROM gate_logs g WHERE g.actor_id=u.id AND g.gate_type='creative' AND g.decided_at_ist::date=$1::text::date)::int
    + (SELECT count(*) FROM meetings m WHERE (m.organizer_id=u.id OR u.id=ANY(m.attendee_ids)) AND (m.planned_at AT TIME ZONE 'Asia/Kolkata')::date=$1::text::date)::int AS load
  FROM users u WHERE u.can_creative_approve AND u.is_active`;

/**
 * Raises SLA and overload alerts, once each.
 * shortcut: runs when someone opens a page, so an alert waits for the next visit; call it from a scheduler once push/WhatsApp is added.
 */
export async function sweepAlerts(q: Q) {
  // A gate waiting too long alerts its own approver, and Basil for both gates.
  await q(
    `INSERT INTO notifications (user_id, trigger_type, message, link, dedupe_key)
     SELECT u.id, 'SLABreach', 'Waiting over ${C.SLA_HOURS} hours for ' || CASE t.gate WHEN 'scope' THEN 'go-ahead' ELSE 'Creative QA' END || ': ' || t.title,
            '/tasks/' || t.id, 'sla:' || t.id || ':' || extract(epoch FROM t.gate_since)::bigint || ':' || u.id
     FROM tasks t JOIN users u ON u.is_active AND (u.can_scope_approve OR (t.gate='creative' AND u.can_creative_approve))
       AND (u.branch_ids IS NULL OR t.branch_id=ANY(u.branch_ids))
     WHERE t.gate IS NOT NULL AND t.gate_since < now() - interval '${C.SLA_HOURS} hours'
     ON CONFLICT (dedupe_key) DO NOTHING`);
  await q(
    `INSERT INTO notifications (user_id, trigger_type, message, link, dedupe_key)
     SELECT h.id, 'Overload', s.full_name || ' has ' || s.load || ' Creative QA items and meetings today (cap ${C.DAILY_CAP})', '/control',
            'load:' || s.id || ':' || $1::text || ':' || h.id
     FROM (${LEAD_LOAD}) s JOIN users h ON h.approval_tier=2 AND h.is_active
     WHERE s.load > ${C.DAILY_CAP} ON CONFLICT (dedupe_key) DO NOTHING`, [istDate()]);
}
