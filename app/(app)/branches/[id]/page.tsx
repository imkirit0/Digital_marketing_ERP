import { notFound } from "next/navigation";
import { BranchForm } from "@/components/branch-form";
import { Form, Submit } from "@/components/form";
import { Empty, Head, Section, TaskList, Value } from "@/components/ui";
import { requireUser } from "@/lib/auth";
import { ASSET_KINDS, LANGS, TEXT_ASSETS } from "@/lib/config";
import { q } from "@/lib/db";
import { listTasks } from "@/lib/queries";
import { canSeeBranch } from "@/lib/services";

export default async function Branch({ params }: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  const id = Number((await params).id) || 0;
  const [b] = await q(`SELECT * FROM branches WHERE id=$1`, [id]);
  if (!b || !canSeeBranch(u, id)) notFound();
  const [assets, tasks] = await Promise.all([q(`SELECT * FROM branch_assets WHERE branch_id=$1 ORDER BY id`, [id]), listTasks(q, [id], { status: "open" })]);
  const open = tasks.filter((t) => t.status !== "locked" && !["approval", "scope"].includes(t.stage_type));
  const kinds = ASSET_KINDS.filter((k) => assets.some((a) => a.kind === k));
  return (
    <>
      <Head title={b.name}><span className="muted">{b.city}, {LANGS[b.default_lang as keyof typeof LANGS]}{!b.is_active && ", inactive"}</span></Head>
      <div className="cols">
        <div>
          <Section title="Asset vault" count={assets.length}>
            {b.vault_url && <p className="mb-3"><a href={b.vault_url} target="_blank" rel="noreferrer">Open the Drive root folder</a></p>}
            {kinds.length ? kinds.map((k) => (
              <div key={k} className="mb-4"><h3>{k}</h3>
                <ul>{assets.filter((a) => a.kind === k).map((a) => (
                  <li key={a.id} className="flex flex-wrap items-center gap-x-4 border-t border-[var(--line)] py-2">
                    <div className="grow"><b>{a.label}</b><br />{/^#[0-9a-f]{3,8}$/i.test(a.value) && <i className="swatch" style={{ background: a.value }} />}<Value v={a.value} /></div>
                    {u.approval_tier >= 1 && <Form op="removeAsset" hidden={{ asset_id: a.id }} confirm={`Remove "${a.label}" from the vault?`} className=""><Submit kind="quiet">Remove</Submit></Form>}
                  </li>
                ))}</ul></div>
            )) : <Empty>Nothing here yet. Add logos, colours, fonts and templates so designers don&apos;t have to ask.</Empty>}
            {u.approval_tier >= 1 && b.is_active && (
              <Form op="addAsset" hidden={{ branch_id: id }} reset className="stack split">
                <div className="grid2">
                  <label className="field">Type<select className="input" name="kind">{ASSET_KINDS.map((k) => <option key={k}>{k}</option>)}</select></label>
                  <label className="field">Name<input className="input" name="label" /></label>
                </div>
                <label className="field">Link or value <small>{TEXT_ASSETS.join(", ")} can be plain text; the rest need a link</small><textarea className="input" name="value" rows={2} /></label>
                <p className="muted">Never put passwords here. The whole team can read it.</p>
                <div><Submit>Add to vault</Submit></div>
              </Form>
            )}
          </Section>
          <Section title="Open tasks" count={open.length}><TaskList tasks={open} empty="No open tasks at this branch." /></Section>
        </div>
        {u.approval_tier >= 2 && <Section title="Branch profile"><BranchForm branch={b} /></Section>}
      </div>
    </>
  );
}
