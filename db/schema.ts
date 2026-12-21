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
  status TEXT NOT NULL CHECK (status IN ('locked','ready','in_progress','pending_approval','changes_requested','blocked','completed')),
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
  created_by INT NOT NULL REFERENCES users(id),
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
BEGIN RAISE EXCEPTION 'audit_events is append-only'; END $$;
CREATE OR REPLACE TRIGGER audit_append_only BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION audit_is_append_only();
-- Supabase can serve public tables over its web API. With RLS on and no policies, only this app's own connection gets in.
DO $$ DECLARE t TEXT; BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname=current_schema() AND NOT rowsecurity AND tablename IN
    ('branches','users','sessions','projects','meetings','tasks','creative_versions','approvals','market_audits','shoot_logs','daily_slots','branch_assets','notifications','audit_events')
  LOOP EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t); END LOOP;
END $$;
`;
