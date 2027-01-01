"use client";
import { useState } from "react";
import { FREQUENCIES, WEEKDAYS } from "@/lib/config";

/** "Repeat" on the task and project forms: saving it turns the form into a recurring routine. */
export function RepeatFields({ canPreApprove }: { canPreApprove: boolean }) {
  const [freq, setFreq] = useState("");
  return (
    <fieldset className="stack">
      <legend>Repeat <small className="muted">optional, for routine work</small></legend>
      <div className="grid2">
        <label className="field">How often
          <select className="input" name="repeat" value={freq} onChange={(e) => setFreq(e.target.value)}>
            <option value="">Just this once</option>
            {Object.entries(FREQUENCIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        {freq === "weekly" && (
          <label className="field">On<select className="input" name="run_day">{WEEKDAYS.map((d, i) => <option key={d} value={i + 1}>{d}</option>)}</select></label>
        )}
        {freq === "monthly" && (
          <label className="field">Day of the month<select className="input" name="run_day">{Array.from({ length: 28 }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}</select></label>
        )}
      </div>
      {freq && (canPreApprove
        ? <label className="check"><input type="checkbox" name="auto_go_ahead" /> Pre-approve for Auto-Go-Ahead: later runs skip the Gate 1 wait</label>
        : <p className="muted">This one is created now. Each later run waits for Basil&apos;s go-ahead unless he pre-approves the routine for Auto-Go-Ahead.</p>)}
    </fieldset>
  );
}
