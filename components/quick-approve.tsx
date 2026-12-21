import Link from "next/link";
import type { Row } from "@/lib/db";
import { q } from "@/lib/db";
import type { User } from "@/lib/services";
import { ago } from "@/lib/time";
import { Form, Submit } from "./form";
import { Icon } from "./icon";
import { Priority, TaskName } from "./ui";

/** One-tap approval from a list. A reason is still recorded when lower tiers are skipped. */
export async function QuickApprove({ task: t, user }: { task: Row; user: User }) {
  const [v] = await q(`SELECT id, label, links FROM creative_versions WHERE task_id=$1 ORDER BY version_no DESC LIMIT 1`, [t.id]);
  const skipping = t.approval_tier < user.approval_tier;
  const tamil = t.approval_tier === 1 && t.tamil_self_written && <label className="check"><input type="checkbox" name="tamil_checked" /> I checked the self-written Tamil copy: {t.tamil_copy}</label>;
  return (
    <div className="approve">
      <span className="tile s-pending_approval"><Icon name={t.stage_type} /></span>
      <div className="grow">
      <div className="row"><Link href={`/tasks/${t.id}`} className="title grow"><TaskName task={t} /></Link><Priority value={t.priority} /></div>
      <div className="meta">
        <span>{t.branch}</span><span>{v.label} by {t.owner}</span>
        <span className={t.sla_breached ? "late" : ""}>With {["", "Shehshadi", "Basil", "Mishal Sir"][t.approval_tier]} for {ago(t.tier_since)}</span>
        {Object.entries(v.links as Record<string, string>).map(([k, url]) => <a key={k} href={url} target="_blank" rel="noreferrer">{k}</a>)}
      </div>
      {skipping ? (
        <div className="row mt-2 items-start">
          <Link href={`/tasks/${t.id}`} className="btn btn-quiet">Review</Link>
          <details className="override"><summary className="btn btn-quiet">Skip lower tiers</summary>
            <Form op="approve" hidden={{ task_id: t.id, version_id: v.id }} className="stack mt-3">
              {tamil}
              <label className="field">Reason<input className="input" name="override_reason" defaultValue="Fast-track sign-off" /></label>
              <div><Submit>Approve and skip lower tiers</Submit></div>
            </Form>
          </details>
        </div>
      ) : (
        <Form op="approve" hidden={{ task_id: t.id, version_id: v.id }} className="stack mt-2">
          {tamil}
          <div className="row"><Submit>Approve</Submit><Link href={`/tasks/${t.id}`} className="btn btn-quiet">Review or send back</Link></div>
        </Form>
      )}
      </div>
    </div>
  );
}
