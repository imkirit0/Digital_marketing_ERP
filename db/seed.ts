import type { Db, Q } from "../lib/db";
import { hashPassword } from "../lib/password";
import { Input } from "../lib/form";
import { OPS, type OpName, type User } from "../lib/services";
import { PLATFORMS } from "../lib/config";
import { istDate } from "../lib/time";

// username, name, title, role, tier, skills, backups (from the handover sheet, unranked)
const TEAM: [string, string, string, string, number, string[], string[]][] = [
  ["mishal", "Mishal Sir", "Leadership / Final Approver", "leader", 3, [], []],
  ["basil", "Basil", "Department Head", "head", 2, [], ["mishal"]],
  ["shehshadi", "Shehshadi", "Marketing Strategist", "strategist", 1, ["Strategy", "Meetings"], ["basil"]],
  ["writer", "Content Writer", "Content Writer", "writer", 0, ["Copy", "Script", "SEO"], ["shehshadi"]],
  ["abi", "Abi", "Video, Meta Ads & Design", "allrounder", 0, ["Meta Ads", "Video Edit", "Poster Design", "Urgent Ops"], ["anal", "adarsh"]],
  ["adarsh", "Adarsh", "Video Shoot & Edit Specialist", "video", 0, ["Video", "Video Edit"], ["abi"]],
  ["ajay", "Ajay", "SEO & Directory Specialist", "seo", 0, ["SEO", "GMB", "Directory"], ["anal"]],
  ["anal", "Anal", "Performance & Social Media", "social", 0, ["Social", "Meta Ads"], ["abi"]],
  ["lal", "Lal", "Graphic Designer", "designer", 0, ["Poster Design"], ["arshad"]],
  ["arshad", "Arshad", "Graphic Designer", "designer", 0, ["Poster Design"], ["lal"]],
  ["sarathi", "Sarathi", "Graphic Designer (Tamil Focus)", "tamil_designer", 0, ["Poster Design", "Tamil"], ["lal", "arshad"]],
  ["mubin", "Mubin", "Market & Sales Analyst", "analyst", 0, ["Audit", "Callbacks"], ["shehshadi"]],
];

export async function seed(db: Db) {
  if ((await db.q(`SELECT 1 FROM users LIMIT 1`)).length) return;
  const pw = process.env.SEED_PASSWORD;
  if (!pw || pw.length < 10)
    throw new Error("Set SEED_PASSWORD (10+ characters) before the first start. It becomes everyone's temporary password.");
  await db.tx(async (q) => {
    await q(`SELECT pg_advisory_xact_lock(7241)`);
    if ((await q(`SELECT 1 FROM users LIMIT 1`)).length) return;
    for (const [username, name, title, role, tier, skills] of TEAM)
      await q(`INSERT INTO users (username, full_name, role_title, role, approval_tier, skills, password_hash) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [username, name, title, role, tier, skills, hashPassword(pw)]);
    for (const [username, , , , , , backups] of TEAM)
      await q(`UPDATE users SET backup_ids = ARRAY(SELECT id FROM users WHERE username = ANY($2::text[]) ORDER BY id) WHERE username=$1`, [username, backups]);
    if (process.env.SEED_DEMO === "1") await demo(q);
  });
}

/** Sample work, created through the real operations so it obeys every rule. */
async function demo(q: Q) {
  const users = Object.fromEntries((await q<User>(`SELECT * FROM users`)).map((u) => [u.username, u]));
  const as = (who: string, op: OpName, data: Record<string, unknown>) => OPS[op](q, users[who], Input.from(data));
  const day = (n: number) => istDate(new Date(Date.now() + n * 86_400_000));
  const task = async (name: string, key: string) =>
    (await q(`SELECT t.id FROM tasks t JOIN projects p ON p.id=t.project_id WHERE p.name=$1 AND t.stage_key=$2`, [name, key]))[0].id;
  const version = async (id: number) => (await q(`SELECT max(id) id FROM creative_versions WHERE task_id=$1`, [id]))[0].id;
  const file = "https://example.com/sample/";

  await as("basil", "saveBranch", { name: "Sample branch: Kochi", city: "Kochi, Kerala", default_lang: "ML", vault_url: file + "kochi", is_active: 1 });
  await as("basil", "saveBranch", { name: "Sample branch: Coimbatore", city: "Coimbatore, Tamil Nadu", default_lang: "TA", vault_url: file + "coimbatore", is_active: 1 });
  const [kochi, kovai] = (await q(`SELECT id FROM branches ORDER BY id`)).map((b) => b.id);
  await as("basil", "addAsset", { branch_id: kochi, kind: "Colour", label: "Primary blue", value: "#0B5FA5" });
  await as("basil", "addAsset", { branch_id: kovai, kind: "Tamil font", label: "Anek Tamil", value: "https://fonts.google.com/specimen/Anek+Tamil" });

  const make = (name: string, type: string, branch: number, lang: string, owners: Record<string, string>, start = -2) =>
    as("shehshadi", "createProject", {
      name, workflow_type: type, branch_id: branch, language: lang, goal: "Bring in enquiries for the next intake", offer: "Early-bird fee until month end",
      brief_text: "Sample brief. Lead with the offer, keep the branch phone number visible, and use the vault logo.",
      start_date: day(start), end_date: day(start + 7), platforms: Object.values(PLATFORMS).flat(),
      ...Object.fromEntries(Object.entries(owners).map(([k, v]) => [`owner_${k}`, users[v].id])),
    });
  const copy = { headline: "New batch starts soon", sub_copy: "Limited seats at your branch", cta: "Call today", caption: "Admissions are open.", hashtags: "#admissions", ad_copy: "Join the next batch." };
  const script = {
    hook: "What changed after the course?", scenes: "Classroom, then interview", voice_over: "Student voice",
    on_screen: "Name and course", caption: "Hear it from our students", hashtags: "#students",
  };
  const links = { link_0: file + "4x5", link_1: file + "9x16", link_2: file + "banner" };
  const signOff = async (id: number, ...who: string[]) => {
    for (const w of who) await as(w, "approve", { task_id: id, version_id: await version(id), tamil_checked: 1 });
  };

  // Finished work from the last two months, so reports have something to show.
  const publish = async (name: string, type: string, branch: number, lang: string, owners: Record<string, string>, start: number) => {
    await make(name, type, branch, lang, owners, start);
    const steps = await q(
      `SELECT t.* FROM tasks t JOIN projects p ON p.id=t.project_id WHERE p.name=$1 AND t.stage_type NOT IN ('parent','brief','approval') ORDER BY t.id`, [name]);
    for (const t of steps) {
      const who = owners[t.stage_key], task_id = t.id;
      if (t.stage_type === "copy")
        await as(who, "copyReady", { task_id, ...copy, ...(type === "video" && script), tamil_copy: "புதிய வகுப்புகள் விரைவில் தொடங்குகின்றன", seo_content: "Sample blog: how to choose the right course." });
      else if (t.stage_type === "shoot") {
        const on = istDate(t.due_at);
        await as(who, "scheduleShoot", { task_id, planned_at: on + "T10:00", planned_mins: 120 });
        await as(who, "enterShootTime", { task_id, start_at: on + "T10:15", end_at: on + "T13:00", reason: "Extra Takes" });
        await as(who, "completeShoot", { task_id, raw_url: file + "footage", travel_mins: 40 });
      } else if (t.stage_type === "design" || t.stage_type === "edit") {
        await as(who, "submitVersion", { task_id, ...links });
        await signOff(task_id, "shehshadi", "basil", "mishal");
      } else
        await as(who, "completeTask", {
          task_id, output_note: "Sample: 12 keywords and an outline", proof_0: file + "post-1", proof_1: file + "post-2", proof_2: file + "post-3",
          campaign_id: `SAMPLE-${task_id}`, cpl: "85.50", roas: "3.2", live_url: file + "blog", rank_check: "Position 14 to 6",
        });
    }
    // The operations stamp "now", so move the finished work back to its own dates. The history log is append-only and keeps the seeding time.
    const [{ id }] = await q(`SELECT id FROM projects WHERE name=$1`, [name]);
    const began = `(p.start_date + time '10:00') AT TIME ZONE 'Asia/Kolkata'`;
    await q(`UPDATE projects p SET created_at=${began} WHERE id=$1`, [id]);
    await q(
      `UPDATE tasks t SET created_at=${began}, completed_at=CASE t.stage_type WHEN 'brief' THEN ${began}
         ELSE coalesce(t.due_at, (p.end_date + time '17:30') AT TIME ZONE 'Asia/Kolkata') - interval '1 hour' END
       FROM projects p WHERE p.id=t.project_id AND p.id=$1`, [id]);
    await q(`UPDATE creative_versions v SET submitted_at=t.completed_at - interval '4 hours' FROM tasks t WHERE t.id=v.task_id AND t.project_id=$1`, [id]);
    await q(`UPDATE approvals a SET decided_at=t.completed_at - (3 - a.tier_level) * interval '1 hour' FROM tasks t WHERE t.id=a.task_id AND t.project_id=$1`, [id]);
  };
  const poster = { copy: "writer", design: "lal", social: "anal", ads: "abi", directory: "ajay" };
  const reel = { copy: "writer", shoot: "adarsh", edit: "adarsh", social: "anal" };
  const blog = { keywords: "ajay", copy: "writer", publish: "ajay" };
  await publish("Sample: Early-bird offer campaign", "campaign", kochi, "ML", poster, -62);
  await publish("Sample: Campus tour reel", "video", kochi, "ML", reel, -50);
  await publish("Sample: Alumni meet poster", "standalone", kovai, "TA", { ...poster, design: "sarathi" }, -38);
  await publish("Sample: Career guide blog", "seo", kochi, "EN", blog, -31);
  await publish("Sample: Placement results campaign", "campaign", kovai, "TA", { ...poster, design: "sarathi" }, -24);
  await publish("Sample: Faculty introduction reel", "video", kovai, "EN", reel, -17);
  await publish("Sample: Open house poster", "standalone", kochi, "EN", { ...poster, design: "arshad" }, -12);

  for (const [ago, branch, title, mom] of [
    [33, kovai, "Sample: Festival plan review", "Agreed the festival poster dates. The branch will share student photos."],
    [6, kochi, "Sample: Admissions pipeline review", "Enquiries are up, follow-up calls are slow. Mubin will list missed callbacks."],
  ] as const) {
    await as("shehshadi", "createMeeting", { branch_id: branch, title, meeting_type: "Branch", planned_at: day(-ago) + "T11:00", attendee_ids: [users.basil.id, users.mubin.id] });
    const [m] = await q(`SELECT max(id) id FROM meetings`);
    await as("shehshadi", "closeMeeting", { meeting_id: m.id, start_at: day(-ago) + "T11:05", end_at: day(-ago) + "T12:00", mom_notes: mom });
    if (branch === kochi)
      await as("shehshadi", "createTask", { branch_id: branch, meeting_id: m.id, title: "Sample: List missed callbacks", assigned_to: users.mubin.id, due_at: day(1) + "T17:00" });
  }
  for (const [ago, branch, activity, source_tag, dropoff, leads_checked, feedback] of [
    [40, kochi, "Callback", "GMB", "Follow-up", 14, "Several callers had not been called back within two days."],
    [26, kovai, "Competitor check", "Walk-in", "Competitor", 8, "A nearby institute offers a free trial class."],
    [9, kochi, "Diagnostic", "Organic", "Trust", 11, "Parents ask for placement proof before visiting."],
  ] as const)
    await as("mubin", "logAudit", { branch_id: branch, audit_date: day(-ago), activity, source_tag, dropoff, leads_checked, feedback });
  await as("mubin", "convertAudit", { audit_id: (await q(`SELECT max(id) id FROM market_audits`))[0].id });
  await q(`UPDATE notifications SET is_read=true, created_at=now() - interval '7 days'`);

  // Work in progress: one example of each state.

  const c = "Sample: January admissions poster";
  await make(c, "campaign", kochi, "ML", { copy: "writer", design: "lal", social: "anal", ads: "abi" });
  await as("writer", "copyReady", { task_id: await task(c, "copy"), ...copy });
  const cd = await task(c, "design");
  await as("lal", "submitVersion", { task_id: cd, ...links });
  await signOff(cd, "shehshadi");
  await q(`UPDATE tasks SET tier_since = now() - interval '30 hours' WHERE id=$1`, [cd]);
  await as("basil", "setPriority", { task_id: cd, priority: "Critical", reason: "Admissions close this month" });

  const s = "Sample: Pongal greeting poster";
  await make(s, "standalone", kovai, "TA", { copy: "writer", design: "sarathi", social: "anal", directory: "ajay" });
  await as("writer", "copyReady", { task_id: await task(s, "copy"), ...copy });
  const sd = await task(s, "design");
  await as("sarathi", "submitVersion", { task_id: sd, link_0: file + "pongal", tamil_copy: "இனிய பொங்கல் நல்வாழ்த்துக்கள்" });

  const v = "Sample: Student testimonial reel";
  await make(v, "video", kochi, "ML", { copy: "writer", shoot: "adarsh", edit: "adarsh", social: "anal" });
  await as("writer", "copyReady", { task_id: await task(v, "copy"), ...script });
  await as("adarsh", "scheduleShoot", { task_id: await task(v, "shoot"), planned_at: day(1) + "T10:00", planned_mins: 120 });

  await make("Sample: Local search refresh", "seo", kochi, "EN", { keywords: "ajay", copy: "writer", publish: "ajay" });
  await make("Sample: Course comparison poster", "standalone", kochi, "EN", { copy: "writer", design: "arshad", social: "anal", directory: "ajay" });

  /** A poster project taken as far as its first submitted version. */
  const submitted = async (name: string, type: string, start?: number) => {
    await make(name, type, kochi, "EN", poster, start);
    await as("writer", "copyReady", { task_id: await task(name, "copy"), ...copy });
    const id = await task(name, "design");
    await as("lal", "submitVersion", { task_id: id, ...links });
    return id;
  };
  const changes = await submitted("Sample: Weekend batch poster", "standalone");
  await as("shehshadi", "requestChanges", { task_id: changes, version_id: await version(changes), reason_tag: "Design", note: "Make the phone number larger and use the vault logo." });
  await as("basil", "setFocus", { task_id: changes });
  await signOff(await submitted("Sample: New course launch", "campaign"), "shehshadi", "basil");

  const blocked = "Sample: Scholarship test campaign";
  const bd = await submitted(blocked, "campaign", -6);
  await as("mishal", "approve", { task_id: bd, version_id: await version(bd), override_reason: "Test date is close" });
  await as("abi", "blockTask", { task_id: await task(blocked, "ads"), reason: "Waiting for the branch to confirm the ad budget" });

  const late = "Sample: Fee reminder poster";
  await make(late, "standalone", kovai, "EN", { ...poster, design: "sarathi" }, -9);
  await as("writer", "copyReady", { task_id: await task(late, "copy"), ...copy });
  await as("basil", "setPriority", { task_id: await task(late, "design"), priority: "High", reason: "Past its due date" });

  const live = "Sample: Classroom walkthrough reel";
  await make(live, "video", kovai, "EN", { ...reel, shoot: "abi" });
  await as("writer", "copyReady", { task_id: await task(live, "copy"), ...script });
  await as("abi", "scheduleShoot", { task_id: await task(live, "shoot"), planned_at: day(0) + "T10:00", planned_mins: 120 });
  await as("abi", "startShoot", { task_id: await task(live, "shoot") });

  await as("mubin", "saveSlot", { slot: 1, note: "Sample: 18 leads yesterday, 4 converted." });
  await as("mubin", "logAudit", {
    branch_id: kovai, audit_date: day(0), activity: "Diagnostic", source_tag: "Meta Ad", dropoff: "Price", leads_checked: 12,
    feedback: "Callers compare fees with a nearby institute and drop off.", suggested_action: "Instalment-plan poster", flagged: 1,
  });
  await as("shehshadi", "createMeeting", {
    branch_id: kochi, title: "Sample: Weekly branch review", meeting_type: "Branch", planned_at: day(0) + "T16:00", attendee_ids: [users.basil.id, users.mubin.id],
  });
}
