// ---------------------------------------------------------------------------
// Defaults for the specs' "Open Decisions". The business owner has not signed
// these off; change them here and the whole app follows.
// ---------------------------------------------------------------------------
export const SLA_HOURS = 24; //            OD-05/FD-05: calendar hours, counted from arrival at the current tier
export const DAILY_CAP = 8; //             OD-05: Shehshadi's approvals + meetings per day before Basil is alerted
export const MAX_FOCUS = 2; //             OD-06: Top Focus marks up to two tasks a day; it does not limit other work
export const OVERRUN_MINS = 120; //        BR-15; the matching rule in db/schema.ts is overrun_flag
// OD-01 statuses: see STATUS below.
// OD-02 Mishal Sir's sign-off is on by default; only Basil or Mishal Sir can switch it off per project.
// OD-03 every platform is required unless unticked in the brief.
// OD-04 Campaign ID is required, the Ad Library link is optional.
// OD-07 both backups are offered, with no ranking between them.
// OD-08 shoot hours = end - start; travel is recorded separately and not added.
// OD-09 CPL and ROAS are typed in by hand.
// OD-13 only an approved creative can be reopened, by Basil or Mishal Sir, and only before anything is published.
// OD-14 workflow type and Meta Ad choice are fixed once a project is created.

export const LANGS = { EN: "English", ML: "Malayalam", TA: "Tamil" } as const;
export const PRIORITIES = ["Critical", "High", "Medium", "Low"] as const;
export const REASON_TAGS = ["Brief", "Copy", "Design", "Edit"] as const;
export const SHOOT_REASONS = ["Field Delay", "Traffic", "Setup Wait", "Extra Takes"] as const;
export const SOURCES = ["Meta Ad", "Organic", "GMB", "Walk-in", "Referral"] as const;
export const DROPOFFS = ["Price", "Trust", "Follow-up", "Stock", "Competitor"] as const;
export const ACTIVITIES = ["Diagnostic", "Callback", "Competitor check"] as const;
export const MEETING_TYPES = ["Branch", "Internal", "Coordination"] as const;
export const ASSET_KINDS = ["Logo", "Colour", "Font", "Tamil font", "Tamil glossary", "Template", "Drive folder", "Guideline"] as const;
export const TEXT_ASSETS: string[] = ["Colour", "Tamil glossary", "Guideline"]; // the rest must be links

export const STATUS: Record<string, string> = {
  locked: "Locked",
  ready: "Ready",
  in_progress: "In progress",
  pending_approval: "Pending approval",
  changes_requested: "Changes requested",
  blocked: "Blocked",
  completed: "Completed",
};
export const OPEN = ["ready", "in_progress", "changes_requested"];

export const ROLES: Record<string, string> = {
  leader: "Leadership",
  head: "Department Head",
  strategist: "Marketing Strategist",
  writer: "Content Writer",
  allrounder: "Video, Meta Ads & Design",
  video: "Video Shoot & Edit",
  seo: "SEO & Directory",
  social: "Performance & Social Media",
  designer: "Graphic Designer",
  tamil_designer: "Graphic Designer (Tamil)",
  analyst: "Market & Sales Analyst",
};

export type Stage = {
  key: string;
  type: string;
  title: string;
  roles: string[]; // who can be picked, best match first
  after?: string;
};
const brief: Stage = { key: "brief", type: "brief", title: "Brief", roles: [] };
const approval = (after: string): Stage => ({ key: "approval", type: "approval", title: "Approval", roles: [], after });
const social: Stage = { key: "social", type: "social", title: "Social media post", roles: ["social", "allrounder"], after: "approval" };
const ads: Stage = { key: "ads", type: "ads", title: "Meta Ads launch", roles: ["allrounder", "social"], after: "approval" };
const design: Stage = { key: "design", type: "design", title: "Poster design", roles: ["designer", "tamil_designer", "allrounder"], after: "copy" };
const copy: Stage = { key: "copy", type: "copy", title: "Copy", roles: ["writer", "strategist"], after: "brief" };

export const WORKFLOWS: Record<string, { name: string; hint: string; stages: Stage[] }> = {
  campaign: {
    name: "Campaign poster",
    hint: "Copy, three poster sizes, approval, then social posts and Meta Ads",
    stages: [brief, copy, design, approval("design"), social, ads],
  },
  standalone: {
    name: "Standalone poster",
    hint: "Copy, poster, approval, then social and directory posts. No Meta Ads",
    stages: [
      brief, copy, design, approval("design"), social,
      { key: "directory", type: "directory", title: "SEO & directory post", roles: ["seo", "social"], after: "approval" },
    ],
  },
  video: {
    name: "Video / Reel",
    hint: "Script, branch shoot, edit, approval, then publishing",
    stages: [
      brief,
      { ...copy, title: "Script" },
      { key: "shoot", type: "shoot", title: "Branch shoot", roles: ["video", "allrounder"], after: "copy" },
      { key: "edit", type: "edit", title: "Video edit", roles: ["video", "allrounder"], after: "shoot" },
      approval("edit"), social, ads,
    ],
  },
  seo: {
    name: "SEO",
    hint: "Keywords and outline, draft, then publish and rank check",
    stages: [
      brief,
      { key: "keywords", type: "note", title: "Keywords & outline", roles: ["seo"], after: "brief" },
      { ...copy, title: "Blog / GMB draft", after: "keywords" },
      { key: "publish", type: "seo_publish", title: "Publish & rank check", roles: ["seo", "social"], after: "copy" },
    ],
  },
  meeting: {
    name: "Meeting",
    hint: "One meeting that closes with minutes and action items",
    stages: [brief, { key: "meeting", type: "meeting", title: "Hold meeting & write MOM", roles: ["strategist", "head"], after: "brief" }],
  },
  audit: {
    name: "Market audit",
    hint: "Branch diagnosis, then a marketing response",
    stages: [
      brief,
      { key: "audit", type: "audit", title: "Branch audit", roles: ["analyst"], after: "brief" },
      { key: "action", type: "note", title: "Decide marketing response", roles: ["strategist", "head"], after: "audit" },
    ],
  },
};
export const stagesFor = (type: string, metaAd: boolean) =>
  WORKFLOWS[type].stages.filter((s) => s.type !== "ads" || metaAd);

export const CREATIVE = ["design", "edit"];
export const PUBLISHING = ["social", "directory", "ads", "seo_publish"];

export const COPY_FIELDS: Record<string, string> = {
  headline: "Headline",
  sub_copy: "Sub-copy",
  cta: "CTA",
  hook: "Hook",
  scenes: "Scene notes",
  voice_over: "Voice-over",
  on_screen: "On-screen text",
  seo_content: "Blog / GMB content",
  tamil_copy: "Tamil copy",
  caption: "Caption",
  hashtags: "Hashtags",
  ad_copy: "Ad copy",
};
const OPTIONAL_COPY = ["tamil_copy"];
export function copyFields(workflow: string, metaAd: boolean, lang: string) {
  const f =
    workflow === "video" ? ["hook", "scenes", "voice_over", "on_screen", "caption", "hashtags"]
    : workflow === "seo" ? ["seo_content"]
    : ["headline", "sub_copy", "cta", "caption", "hashtags"];
  if (metaAd) f.push("ad_copy");
  if (lang === "TA" && workflow !== "seo") f.push("tamil_copy");
  return f.map((key) => ({ key, required: !OPTIONAL_COPY.includes(key) }));
}

export function creativeFormats(workflow: string): { key: string; required: boolean }[] {
  if (workflow === "video") return [{ key: "Edited video", required: true }];
  const all = workflow === "campaign";
  return [
    { key: "4:5 poster", required: true },
    { key: "9:16 poster", required: all },
    { key: "Ad banner", required: all },
  ];
}

export const PLATFORMS: Record<string, string[]> = {
  social: ["Instagram", "Facebook", "LinkedIn"],
  directory: ["Google Business Profile", "Pinterest", "Other directory"],
};

export const SKILL_TAG: Record<string, string> = {
  ads: "Meta Ads", shoot: "Video", edit: "Video Edit", design: "Poster Design", note: "Urgent Ops",
};

export const DAILY_PLAN: Record<string, { time: string; title: string; detail: string; noteRequired?: boolean }[]> = {
  writer: [
    { time: "9:30 – 10:30 AM", title: "Priority check", detail: "Review the queue, urgent designer tasks first" },
    { time: "10:30 AM – 1:30 PM", title: "Poster and ad copy", detail: "3 primary texts and 5 headline variants" },
    { time: "2:30 – 4:30 PM", title: "Scripts and blogs", detail: "Hook, scenes, VO, on-screen text; Ajay's blog briefs" },
    { time: "4:30 – 5:30 PM", title: "Revisions and next-day prep", detail: "Clear feedback so designers start with copy ready" },
  ],
  analyst: [
    { time: "9:30 – 11:00 AM", title: "Lead vs. sales pulse", detail: "Yesterday's leads against sales, per branch", noteRequired: true },
    { time: "11:00 AM – 2:00 PM", title: "Callbacks and mystery checks", detail: "10–15 unconverted leads, plus local competitors", noteRequired: true },
    { time: "2:30 – 4:30 PM", title: "Root cause and recommendations", detail: "Tag drop-offs and convert findings to tasks", noteRequired: true },
    { time: "4:30 – 5:30 PM", title: "End-of-day summary", detail: "Goes to Basil and Mishal Sir", noteRequired: true },
  ],
};
