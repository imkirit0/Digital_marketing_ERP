"use client";
import { useState } from "react";
import { LANGS, PLATFORMS, WORKFLOWS, stagesFor } from "@/lib/config";
import { Form, Submit } from "./form";

type Person = { id: number; full_name: string; role: string; branch_ids: number[] | null; is_on_leave: boolean };
type Branch = { id: number; name: string; default_lang: string };

export function BriefBuilder({ branches, people, canWaive, initial }: {
  branches: Branch[]; people: Person[]; canWaive: boolean;
  initial: { branch: number | null; insight: string; auditId: number | null; start: string; end: string };
}) {
  const [type, setType] = useState("campaign");
  const [branch, setBranch] = useState(initial.branch ?? branches[0]?.id);
  const [lang, setLang] = useState(branches.find((b) => b.id === branch)?.default_lang ?? "EN");
  const [videoAds, setVideoAds] = useState(false);
  const stages = stagesFor(type, type === "campaign" || (type === "video" && videoAds));

  const candidates = (key: string, roles: string[]) => {
    const ranked = key === "design" && lang === "TA" ? ["tamil_designer", ...roles] : roles;
    return people
      .filter((p) => roles.includes(p.role) && (!p.branch_ids || p.branch_ids.includes(branch)))
      .sort((a, b) => Number(a.is_on_leave) - Number(b.is_on_leave) || ranked.indexOf(a.role) - ranked.indexOf(b.role));
  };

  return (
    <Form op="createProject" hidden={{ audit_id: initial.auditId }} className="stack wide-gap">
      <fieldset className="stack">
        <legend>What are you making?</legend>
        <div className="choices">
          {Object.entries(WORKFLOWS).map(([k, w]) => (
            <label key={k} className="choice">
              <input type="radio" name="workflow_type" value={k} checked={type === k} onChange={() => setType(k)} />
              <span><b>{w.name}</b><small>{w.hint}</small></span>
            </label>
          ))}
        </div>
        {type === "video" && (
          <label className="check"><input type="checkbox" name="requires_meta_ad" checked={videoAds} onChange={(e) => setVideoAds(e.target.checked)} /> Also run this as a Meta video ad</label>
        )}
      </fieldset>

      <fieldset className="stack">
        <legend>Brief</legend>
        <div className="grid2">
          <label className="field">Branch
            <select className="input" name="branch_id" value={branch} onChange={(e) => {
              const id = Number(e.target.value);
              setBranch(id);
              setLang(branches.find((b) => b.id === id)!.default_lang);
            }}>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>
          <label className="field">Creative language
            <select className="input" name="language" value={lang} onChange={(e) => setLang(e.target.value)}>
              {Object.entries(LANGS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
        </div>
        <label className="field">Project name<input className="input" name="name" maxLength={200} /></label>
        <label className="field">Goal<input className="input" name="goal" placeholder="What should this get people to do?" /></label>
        <label className="field">Offer <small>optional</small><input className="input" name="offer" /></label>
        <label className="field">Brief<textarea className="input" name="brief_text" rows={5} placeholder="Audience, key message, must-haves, things to avoid" /></label>
        <label className="field">Market insight <small>optional</small><textarea className="input" name="insight" rows={3} defaultValue={initial.insight} /></label>
      </fieldset>

      <fieldset className="stack">
        <legend>Who and when</legend>
        <div className="grid2">
          <label className="field">Start<input className="input" type="date" name="start_date" defaultValue={initial.start} /></label>
          <label className="field">Finish by<input className="input" type="date" name="end_date" defaultValue={initial.end} /></label>
        </div>
        <p className="muted">Step deadlines are spread evenly between these dates. You can change each one later.</p>
        <div className="grid2">
          {stages.filter((s) => s.roles.length).map((s) => {
            const c = candidates(s.key, s.roles);
            return (
              <label key={`${type}-${lang}-${branch}-${s.key}`} className="field">{s.title}
                <select className="input" name={`owner_${s.key}`} defaultValue={c[0]?.id ?? ""}>
                  {c.map((p) => <option key={p.id} value={p.id}>{p.full_name}{p.is_on_leave ? " (on leave)" : ""}</option>)}
                  <option value="">Decide later</option>
                </select>
              </label>
            );
          })}
        </div>
      </fieldset>

      {stages.filter((s) => PLATFORMS[s.type]).map((s) => (
        <fieldset key={`${type}-${s.key}`}>
          <legend>{s.title}: where it must go live</legend>
          <div className="row">
            {PLATFORMS[s.type].map((p) => <label key={p} className="check"><input type="checkbox" name="platforms" value={p} defaultChecked /> {p}</label>)}
          </div>
        </fieldset>
      ))}
      {canWaive && stages.some((s) => s.type === "approval") && (
        <label className="check"><input type="checkbox" name="skip_final_signoff" /> Basil&apos;s approval is final (skip Mishal Sir&apos;s sign-off)</label>
      )}
      <div><Submit>Create project</Submit></div>
    </Form>
  );
}
