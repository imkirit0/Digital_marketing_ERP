import { ROLES } from "@/lib/config";
import type { Row } from "@/lib/db";
import { Form, Submit } from "./form";

export function UserForm({ person: p, people, branches, viewerTier }: { person?: Row; people: Row[]; branches: Row[]; viewerTier: number }) {
  const roles = Object.entries(ROLES).filter(([k]) => viewerTier >= 3 || !["leader", "head"].includes(k));
  return (
    <Form op="saveUser" hidden={{ user_id: p?.id }}>
      <div className="grid2">
        <label className="field">Name<input className="input" name="full_name" defaultValue={p?.full_name} /></label>
        <label className="field">Username<input className="input" name="username" autoCapitalize="none" defaultValue={p?.username} /></label>
        <label className="field">Job title<input className="input" name="role_title" defaultValue={p?.role_title} /></label>
        <label className="field">Role <small>decides access level</small><select className="input" name="role" defaultValue={p?.role ?? "designer"}>{roles.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label className="field">Skills <small>separate with commas</small><input className="input" name="skills" defaultValue={p?.skills.join(", ")} /></label>
        <label className="field">Temporary password <small>{p ? "leave empty to keep the current one" : "at least 10 characters"}</small><input className="input" name="password" type="password" autoComplete="new-password" /></label>
      </div>
      <fieldset><legend>Backups during leave</legend><div className="row">{people.filter((x) => x.id !== p?.id).map((x) => <label key={x.id} className="check"><input type="checkbox" name="backup_ids" value={x.id} defaultChecked={p?.backup_ids.includes(x.id)} /> {x.full_name}</label>)}</div></fieldset>
      <fieldset><legend>Branch access</legend>
        <label className="check"><input type="checkbox" name="all_branches" defaultChecked={!p?.branch_ids} /> Every branch, including new ones</label>
        <p className="muted">Or untick that and choose:</p>
        <div className="row">{branches.map((b) => <label key={b.id} className="check"><input type="checkbox" name="branch_ids" value={b.id} defaultChecked={p?.branch_ids?.includes(b.id)} /> {b.name}</label>)}</div>
      </fieldset>
      <fieldset><legend>Approval gates <small className="muted">{viewerTier >= 3 ? "checked on the server for every decision" : "only Mishal Sir can change these"}</small></legend>
        <div className="row">
          {[["can_scope_approve", "Gate 1: Scope / Go-Ahead"], ["can_creative_approve", "Gate 2: Creative QA"], ["can_override", "Urgent override"]].map(([k, label]) => (
            <label key={k} className="check"><input type="checkbox" name={k} defaultChecked={!!p?.[k]} disabled={viewerTier < 3} /> {label}</label>
          ))}
        </div>
      </fieldset>
      <label className="check"><input type="checkbox" name="is_active" defaultChecked={p?.is_active ?? true} /> Active: can sign in</label>
      <div><Submit>Save account</Submit></div>
    </Form>
  );
}
