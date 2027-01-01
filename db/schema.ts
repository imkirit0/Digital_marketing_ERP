// Runs on every boot, so every statement must be safe to repeat.
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS branches (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  city TEXT NOT NULL,
  default_lang TEXT NOT NULL CHECK (default_lang IN ('EN','ML','TA')),
  vault_url TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  role_title TEXT NOT NULL,
  role TEXT NOT NULL,
  approval_tier INT NOT NULL DEFAULT 0 CHECK (approval_tier BETWEEN 0 AND 3),
  skills TEXT[] NOT NULL DEFAULT '{}',
  backup_ids INT[] NOT NULL DEFAULT '{}',
  branch_ids INT[],                       -- NULL = every branch
  is_on_leave BOOLEAN NOT NULL DEFAULT false,
  is_active BOOLEAN NOT NULL DEFAULT true,
  password_hash TEXT NOT NULL,
  must_change_password BOOLEAN NOT NULL DEFAULT true,
  failed_logins INT NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id),
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS projects (
  id SERIAL PRIMARY KEY,
  branch_id INT NOT NULL REFERENCES branches(id),
  name TEXT NOT NULL,
  workflow_type TEXT NOT NULL CHECK (workflow_type IN ('campaign','standalone','video','seo','meeting','audit')),
  goal TEXT NOT NULL,
  offer TEXT NOT NULL DEFAULT '',
  insight TEXT NOT NULL DEFAULT '',
  brief_text TEXT NOT NULL,
  language TEXT NOT NULL CHECK (language IN ('EN','ML','TA')),
  requires_meta_ad BOOLEAN NOT NULL DEFAULT false,
  needs_final_signoff BOOLEAN NOT NULL DEFAULT true,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL CHECK (end_date >= start_date),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','completed')),
  created_by INT NOT NULL REFERENCES users(id),
  source_audit_id INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS meetings (
  id SERIAL PRIMARY KEY,
  branch_id INT NOT NULL REFERENCES branches(id),
  task_id INT,
  organizer_id INT NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  meeting_type TEXT NOT NULL CHECK (meeting_type IN ('Branch','Internal','Coordination')),
  planned_at TIMESTAMPTZ NOT NULL,
  start_at TIMESTAMPTZ,
  end_at TIMESTAMPTZ,
  duration_mins INT,
  attendee_ids INT[] NOT NULL DEFAULT '{}',
  mom_notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','completed')),
  CHECK (end_at > start_at),
  CHECK (status <> 'completed' OR (duration_mins IS NOT NULL AND mom_notes <> ''))
);
CREATE TABLE IF NOT EXISTS tasks (
  id SERIAL PRIMARY KEY,
  project_id INT REFERENCES projects(id),
  branch_id INT NOT NULL REFERENCES branches(id),
  parent_task_id INT REFERENCES tasks(id),
  predecessor_id INT REFERENCES tasks(id),
  stage_key TEXT,                         -- NULL for one-off tasks
  step_order INT NOT NULL DEFAULT 1,
  stage_type TEXT NOT NULL,
  title TEXT NOT NULL,
  instructions TEXT NOT NULL DEFAULT '',
  assigned_to INT REFERENCES users(id),
  status TEXT NOT NULL,                   -- allowed values: tasks_status_check below
  priority TEXT CHECK (priority IN ('Critical','High','Medium','Low')),
  due_at TIMESTAMPTZ,
  copy JSONB NOT NULL DEFAULT '{}',
  tamil_copy TEXT NOT NULL DEFAULT '',
  tamil_self_written BOOLEAN NOT NULL DEFAULT false,
  requires_meta_ad BOOLEAN NOT NULL DEFAULT false,
  revision_count INT NOT NULL DEFAULT 0,
  approval_tier INT,
  tier_since TIMESTAMPTZ,
  required_proof TEXT[] NOT NULL DEFAULT '{}',
  proof JSONB NOT NULL DEFAULT '{}',
  output_note TEXT NOT NULL DEFAULT '',
  blocked_reason TEXT,
  focus_date DATE,
  audit_id INT,
  meeting_id INT REFERENCES meetings(id),
  created_by_user_id INT NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  UNIQUE (project_id, stage_key),         -- a repeated event can never create a second copy of a stage
  CHECK (stage_type <> 'ads' OR requires_meta_ad)
);
CREATE INDEX IF NOT EXISTS tasks_assignee ON tasks (assigned_to, status);
CREATE INDEX IF NOT EXISTS tasks_predecessor ON tasks (predecessor_id);
CREATE TABLE IF NOT EXISTS creative_versions (
  id SERIAL PRIMARY KEY,
  task_id INT NOT NULL REFERENCES tasks(id),
  version_no INT NOT NULL,
  label TEXT NOT NULL,
  links JSONB NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  uploader_id INT NOT NULL REFERENCES users(id),
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (task_id, version_no)
);
CREATE TABLE IF NOT EXISTS approvals (
  id SERIAL PRIMARY KEY,
  task_id INT NOT NULL REFERENCES tasks(id),
  version_id INT NOT NULL REFERENCES creative_versions(id),
  tier_level INT NOT NULL CHECK (tier_level BETWEEN 1 AND 3),
  decision TEXT NOT NULL CHECK (decision IN ('Approved','Changes requested','Bypassed','Revoked')),
  approver_id INT REFERENCES users(id),
  auto_bypassed_by INT REFERENCES users(id),
  reason_tag TEXT CHECK (reason_tag IN ('Brief','Copy','Design','Edit')),
  note TEXT NOT NULL DEFAULT '',
  decided_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS market_audits (
  id SERIAL PRIMARY KEY,
  branch_id INT NOT NULL REFERENCES branches(id),
  task_id INT REFERENCES tasks(id),
  logged_by INT NOT NULL REFERENCES users(id),
  audit_date DATE NOT NULL,
  activity TEXT NOT NULL CHECK (activity IN ('Diagnostic','Callback','Competitor check')),
  source_tag TEXT NOT NULL CHECK (source_tag IN ('Meta Ad','Organic','GMB','Walk-in','Referral')),
  dropoff TEXT NOT NULL CHECK (dropoff IN ('Price','Trust','Follow-up','Stock','Competitor')),
  leads_checked INT NOT NULL CHECK (leads_checked >= 0),
  feedback TEXT NOT NULL,
  suggested_action TEXT NOT NULL DEFAULT '',
  campaign_ref TEXT NOT NULL DEFAULT '',
  flagged BOOLEAN NOT NULL DEFAULT false,
  linked_task_id INT REFERENCES tasks(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS shoot_logs (
  id SERIAL PRIMARY KEY,
  task_id INT NOT NULL UNIQUE REFERENCES tasks(id),
  branch_id INT NOT NULL REFERENCES branches(id),
  shooter_id INT NOT NULL REFERENCES users(id),
  planned_at TIMESTAMPTZ,
  planned_mins INT CHECK (planned_mins > 0),
  start_at TIMESTAMPTZ,
  end_at TIMESTAMPTZ,
  travel_mins INT NOT NULL DEFAULT 0 CHECK (travel_mins >= 0),
  duration_mins INT CHECK (duration_mins > 0),
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','in_field','completed')),
  raw_url TEXT,
  reason TEXT CHECK (reason IN ('Field Delay','Traffic','Setup Wait','Extra Takes')),
  is_retroactive BOOLEAN NOT NULL DEFAULT false,
  overrun_flag BOOLEAN GENERATED ALWAYS AS (coalesce(duration_mins - planned_mins > 120, false)) STORED,
  CHECK (end_at > start_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS one_live_shoot ON shoot_logs (shooter_id) WHERE status = 'in_field';
CREATE TABLE IF NOT EXISTS daily_slots (
  user_id INT NOT NULL REFERENCES users(id),
  slot_date DATE NOT NULL,
  slot INT NOT NULL CHECK (slot BETWEEN 1 AND 4),
  note TEXT NOT NULL DEFAULT '',
  done_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, slot_date, slot)
);
CREATE TABLE IF NOT EXISTS branch_assets (
  id SERIAL PRIMARY KEY,
  branch_id INT NOT NULL REFERENCES branches(id),
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  value TEXT NOT NULL,
  added_by INT NOT NULL REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS notifications (
  id SERIAL PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id),
  trigger_type TEXT NOT NULL,
  message TEXT NOT NULL,
  link TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'InApp',
  is_read BOOLEAN NOT NULL DEFAULT false,
  dedupe_key TEXT UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notifications_user ON notifications (user_id, is_read);
CREATE TABLE IF NOT EXISTS audit_events (
  id SERIAL PRIMARY KEY,
  actor_id INT REFERENCES users(id),
  entity TEXT NOT NULL,
  entity_id INT,
  action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  before JSONB,
  after JSONB,
  at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_entity ON audit_events (entity, entity_id);
CREATE OR REPLACE FUNCTION audit_is_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME; END $$;
CREATE OR REPLACE TRIGGER audit_append_only BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION audit_is_append_only();

-- ===================== v5.2: dual-gate approvals =====================
-- Gate 1 Scope / Go-Ahead (can_scope_approve), Gate 2 Creative QA (can_creative_approve), urgent override (can_override).
-- Enforced in lib/services.ts; the flags are never inferred from the screen.
ALTER TABLE users ADD COLUMN IF NOT EXISTS can_scope_approve BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS can_creative_approve BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS can_override BOOLEAN NOT NULL DEFAULT false;

-- Databases from v5.1 named the creator column created_by. An earlier draft of v5.2 added created_by_user_id next to it:
-- then the values are copied over and the old column stops being required (it is kept, unused, so nothing is lost).
DO $$ DECLARE
  has_old BOOLEAN := EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='tasks' AND column_name='created_by');
  has_new BOOLEAN := EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='tasks' AND column_name='created_by_user_id');
BEGIN
  IF has_old AND NOT has_new THEN
    ALTER TABLE tasks RENAME COLUMN created_by TO created_by_user_id;
  ELSIF has_old AND has_new THEN
    UPDATE tasks SET created_by_user_id = created_by WHERE created_by_user_id IS NULL;
    ALTER TABLE tasks ALTER COLUMN created_by DROP NOT NULL;
    ALTER TABLE tasks ALTER COLUMN created_by_user_id SET NOT NULL;
  END IF;
END $$;
-- Work from before v5.2 has no source; new work must name one (checked against lib/config.ts TASK_SOURCES).
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS source_tag TEXT NOT NULL DEFAULT 'Not recorded';
UPDATE tasks SET source_tag = 'Not recorded' WHERE source_tag IS NULL;
ALTER TABLE tasks ALTER COLUMN source_tag SET NOT NULL;
ALTER TABLE tasks ALTER COLUMN source_tag DROP DEFAULT;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS source_tag TEXT NOT NULL DEFAULT 'Not recorded';
UPDATE projects SET source_tag = 'Not recorded' WHERE source_tag IS NULL;
ALTER TABLE projects ALTER COLUMN source_tag SET NOT NULL;
ALTER TABLE projects ALTER COLUMN source_tag DROP DEFAULT;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS is_auto_go_ahead BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS spot_check_flag BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS gate TEXT;                 -- the gate this task is waiting at, if any
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS gate_since TIMESTAMPTZ;    -- when it arrived there (SLA clock)
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS forwarded_to INT[] NOT NULL DEFAULT '{}'; -- extra reviewers of the pending creative
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS final_approved_at TIMESTAMPTZ;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS template_id INT;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS blocked_from TEXT;        -- the status a blocked task returns to when it is resumed

-- Creatives that were waiting in the old tier chain now wait at Gate 2.
UPDATE tasks SET gate='creative', gate_since=coalesce(tier_since, now()), approval_tier=NULL
  WHERE status='pending_approval' AND gate IS NULL AND stage_type IN ('design','edit');
ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_status_check;
ALTER TABLE tasks ADD CONSTRAINT tasks_status_check CHECK (status IN
  ('locked','ready','in_progress','pending_go_ahead','pending_approval','changes_requested','blocked','rejected','completed'));
ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_gate_check;
ALTER TABLE tasks ADD CONSTRAINT tasks_gate_check CHECK (
  (gate IS NULL AND status <> 'pending_go_ahead')
  OR (gate = 'scope' AND status = 'pending_go_ahead' AND gate_since IS NOT NULL)
  OR (gate = 'creative' AND status = 'pending_approval' AND gate_since IS NOT NULL AND stage_type IN ('design','edit')));
CREATE INDEX IF NOT EXISTS tasks_gate ON tasks (gate) WHERE gate IS NOT NULL;

-- Replaces the three-tier approvals table, which is kept only as read-only history from v5.1.
-- Times are stored as an instant and, for reading and reports, as IST wall-clock time.
-- Built column by column so that a database holding an earlier draft of this table (with approver_id) is brought into line.
CREATE TABLE IF NOT EXISTS gate_logs (
  id SERIAL PRIMARY KEY,
  task_id INT NOT NULL REFERENCES tasks(id),
  gate_type TEXT NOT NULL,
  decision TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  decided_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='gate_logs' AND column_name='approver_id')
     AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='gate_logs' AND column_name='actor_id') THEN
    ALTER TABLE gate_logs RENAME COLUMN approver_id TO actor_id;
  END IF;
END $$;
ALTER TABLE gate_logs ADD COLUMN IF NOT EXISTS version_id INT REFERENCES creative_versions(id);
ALTER TABLE gate_logs ADD COLUMN IF NOT EXISTS overridden_gate TEXT;
ALTER TABLE gate_logs ADD COLUMN IF NOT EXISTS reject_reason_tag TEXT;
ALTER TABLE gate_logs ADD COLUMN IF NOT EXISTS actor_id INT REFERENCES users(id);           -- NULL only for Auto-Go-Ahead
ALTER TABLE gate_logs ADD COLUMN IF NOT EXISTS pending_with INT REFERENCES users(id);       -- the gate's own approver, when someone else decided
ALTER TABLE gate_logs ADD COLUMN IF NOT EXISTS is_intervention BOOLEAN NOT NULL DEFAULT false; -- decided by someone other than the gate's own approver
ALTER TABLE gate_logs ADD COLUMN IF NOT EXISTS decided_at_ist TIMESTAMP GENERATED ALWAYS AS (decided_at AT TIME ZONE 'Asia/Kolkata') STORED;
ALTER TABLE gate_logs DROP CONSTRAINT IF EXISTS gate_logs_gate_type_check;
ALTER TABLE gate_logs ADD CONSTRAINT gate_logs_gate_type_check CHECK (gate_type IN ('scope','creative','override'));
ALTER TABLE gate_logs DROP CONSTRAINT IF EXISTS gate_logs_decision_check;
ALTER TABLE gate_logs ADD CONSTRAINT gate_logs_decision_check CHECK (decision IN ('approved','rejected','auto'));
ALTER TABLE gate_logs DROP CONSTRAINT IF EXISTS gate_logs_rules_check;
ALTER TABLE gate_logs ADD CONSTRAINT gate_logs_rules_check CHECK (
  ((decision = 'rejected') = (reject_reason_tag IS NOT NULL))
  AND (reject_reason_tag IS NULL
    OR (gate_type = 'scope' AND reject_reason_tag IN ('Not Priority','Duplicate','Hold for Branch'))
    OR (gate_type = 'creative' AND reject_reason_tag IN ('Copy Fix','Brand/Tamil Tone','Design Polish')))
  AND (decision <> 'auto' OR (gate_type = 'scope' AND actor_id IS NULL))
  AND (decision = 'auto' OR actor_id IS NOT NULL)
  AND ((gate_type = 'override') = (overridden_gate IS NOT NULL))
  AND (overridden_gate IS NULL OR overridden_gate IN ('scope','creative'))
  AND (gate_type <> 'override' OR decision = 'approved')
  AND (gate_type <> 'creative' OR version_id IS NOT NULL));
CREATE INDEX IF NOT EXISTS gate_logs_task ON gate_logs (task_id);

-- Shehshadi forwarding a pending creative to Basil and/or Mishal Sir, and Basil escalating to Mishal Sir.
CREATE TABLE IF NOT EXISTS gate_referrals (
  id SERIAL PRIMARY KEY,
  task_id INT NOT NULL REFERENCES tasks(id),
  version_id INT NOT NULL REFERENCES creative_versions(id),
  kind TEXT NOT NULL CHECK (kind IN ('forward','escalate')),
  from_user_id INT NOT NULL REFERENCES users(id),
  to_user_ids INT[] NOT NULL CHECK (cardinality(to_user_ids) > 0),
  reason TEXT NOT NULL CHECK (reason <> ''),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at_ist TIMESTAMP GENERATED ALWAYS AS (created_at AT TIME ZONE 'Asia/Kolkata') STORED
);
CREATE INDEX IF NOT EXISTS gate_referrals_task ON gate_referrals (task_id);

-- Work-level discussion. Append-only: a comment is never edited or deleted, so review feedback can't be rewritten.
CREATE TABLE IF NOT EXISTS task_comments (
  id SERIAL PRIMARY KEY,
  task_id INT NOT NULL REFERENCES tasks(id),
  parent_comment_id INT REFERENCES task_comments(id),
  author_user_id INT NOT NULL REFERENCES users(id),
  comment_text TEXT NOT NULL CHECK (comment_text <> ''),
  refers_to TEXT CHECK (refers_to IN ('status','brief','version','decision')),
  version_id INT REFERENCES creative_versions(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at_ist TIMESTAMP GENERATED ALWAYS AS (created_at AT TIME ZONE 'Asia/Kolkata') STORED
);
CREATE INDEX IF NOT EXISTS task_comments_task ON task_comments (task_id);

-- Recurring / routine work. A template replays the form it was saved from.
CREATE TABLE IF NOT EXISTS task_templates (
  id SERIAL PRIMARY KEY,
  branch_id INT NOT NULL REFERENCES branches(id),
  kind TEXT NOT NULL CHECK (kind IN ('task','project')),
  title TEXT NOT NULL,
  payload JSONB NOT NULL,
  frequency TEXT NOT NULL CHECK (frequency IN ('daily','weekly','monthly')),
  run_day INT,
  auto_go_ahead BOOLEAN NOT NULL DEFAULT false,
  pre_approved_by INT REFERENCES users(id),
  pre_approved_at TIMESTAMPTZ,
  is_active BOOLEAN NOT NULL DEFAULT true,
  last_error TEXT,
  created_by INT NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((frequency = 'daily' AND run_day IS NULL) OR (frequency = 'weekly' AND run_day BETWEEN 1 AND 7)
    OR (frequency = 'monthly' AND run_day BETWEEN 1 AND 28)),
  CHECK (NOT auto_go_ahead OR (pre_approved_by IS NOT NULL AND pre_approved_at IS NOT NULL))
);
-- One row per template per IST day, claimed before the work is created, so a day can never run twice.
CREATE TABLE IF NOT EXISTS template_runs (
  template_id INT NOT NULL REFERENCES task_templates(id),
  run_date DATE NOT NULL,
  task_id INT REFERENCES tasks(id),
  error TEXT,
  PRIMARY KEY (template_id, run_date)
);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='tasks_template_fk') THEN
    ALTER TABLE tasks ADD CONSTRAINT tasks_template_fk FOREIGN KEY (template_id) REFERENCES task_templates(id);
  END IF;
END $$;

-- One-time data steps (see lib/migrate.ts).
CREATE TABLE IF NOT EXISTS app_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now());

CREATE OR REPLACE TRIGGER gate_logs_append_only BEFORE UPDATE OR DELETE ON gate_logs
  FOR EACH ROW EXECUTE FUNCTION audit_is_append_only();
CREATE OR REPLACE TRIGGER gate_referrals_append_only BEFORE UPDATE OR DELETE ON gate_referrals
  FOR EACH ROW EXECUTE FUNCTION audit_is_append_only();
CREATE OR REPLACE TRIGGER task_comments_append_only BEFORE UPDATE OR DELETE ON task_comments
  FOR EACH ROW EXECUTE FUNCTION audit_is_append_only();

-- Supabase can serve public tables over its web API. With RLS on and no policies, only this app's own connection gets in.
DO $$ DECLARE t TEXT; BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname=current_schema() AND NOT rowsecurity AND tablename IN
    ('branches','users','sessions','projects','meetings','tasks','creative_versions','approvals','market_audits','shoot_logs','daily_slots','branch_assets','notifications','audit_events',
     'gate_logs','gate_referrals','task_comments','task_templates','template_runs','app_migrations')
  LOOP EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t); END LOOP;
END $$;
`;
