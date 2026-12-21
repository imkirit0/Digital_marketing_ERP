import { LANGS } from "@/lib/config";
import type { Row } from "@/lib/db";
import { Form, Submit } from "./form";

export function BranchForm({ branch: b }: { branch?: Row }) {
  return (
    <Form op="saveBranch" hidden={{ branch_id: b?.id }}>
      <div className="grid2">
        <label className="field">Name<input className="input" name="name" defaultValue={b?.name} /></label>
        <label className="field">City / region<input className="input" name="city" defaultValue={b?.city} /></label>
        <label className="field">Default creative language<select className="input" name="default_lang" defaultValue={b?.default_lang}>{Object.entries(LANGS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label className="field">Drive root folder <small>optional</small><input className="input" type="url" name="vault_url" placeholder="https://" defaultValue={b?.vault_url} /></label>
      </div>
      <label className="check"><input type="checkbox" name="is_active" defaultChecked={b?.is_active ?? true} /> Active: accepts new work</label>
      <div><Submit>Save branch</Submit></div>
    </Form>
  );
}
