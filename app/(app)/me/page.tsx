import Link from "next/link";
import { Form, Submit } from "@/components/form";
import { Head, Section } from "@/components/ui";
import { activeUsers, mustChangePassword, requireUser } from "@/lib/auth";

export default async function Me() {
  const u = await requireUser(0, { passwordPage: true });
  const people = await activeUsers();
  return (
    <div className="max-w-2xl">
      <Head title={u.full_name} />
      {mustChangePassword(u) && <p className="error mb-5">Choose your own password to start using the app.</p>}
      <Section title="Profile">
        <dl className="kv">
          <div><dt>Role</dt><dd>{u.role_title}</dd></div>
          <div><dt>Approval rights</dt><dd>{[u.can_scope_approve && "Gate 1 Scope / Go-Ahead", u.can_creative_approve && "Gate 2 Creative QA", u.can_override && "Urgent override"].filter(Boolean).join(", ") || "None. You can create tasks; approvers decide them"}</dd></div>
          <div><dt>Skills</dt><dd>{u.skills.join(", ") || "None listed"}</dd></div>
          <div><dt>Backup during leave</dt><dd>{people.filter((p) => u.backup_ids.includes(p.id)).map((p) => p.full_name).join(" or ") || "None set"}</dd></div>
          <div><dt>Availability</dt><dd>{u.is_on_leave ? "On leave" : "Available"}</dd></div>
        </dl>
        <p className="split"><Link href={`/team/${u.id}`}>Leave and task hand-over</Link></p>
      </Section>
      <Section title="Change password">
        <Form op="changePassword" reset>
          <label className="field">Current password<input className="input" type="password" name="current" autoComplete="current-password" /></label>
          <label className="field">New password <small>at least 10 characters</small><input className="input" type="password" name="next" autoComplete="new-password" /></label>
          <div><Submit>Change password</Submit></div>
        </Form>
      </Section>
    </div>
  );
}
