import type { Row } from "@/lib/db";
import { COMMENT_REFERS } from "@/lib/config";
import { fmtDateTime } from "@/lib/time";
import { Avatar } from "./avatar";
import { Form, Submit } from "./form";
import { Empty } from "./ui";

function Comment({ c }: { c: Row }) {
  return (
    <div className="comment" id={`c${c.id}`}>
      <p className="who"><Avatar name={c.author} /><b>{c.author}</b><small>{c.role_title}</small><time>{fmtDateTime(c.created_at)} IST</time></p>
      {(c.refers_to || c.version_label) && <p className="muted">{c.refers_to && `About: ${COMMENT_REFERS[c.refers_to]}`}{c.refers_to && c.version_label && " · "}{c.version_label && `on ${c.version_label}`}</p>}
      <p className="pre">{c.comment_text}</p>
    </div>
  );
}

/**
 * Task-level threads (v5.2 §14). Comments are append-only and never act on the task:
 * approving, sending back, forwarding and priority keep their own controls.
 */
export function Discussion({ taskId, comments, canStart, isCreative }: { taskId: number; comments: Row[]; canStart: boolean; isCreative: boolean }) {
  const roots = comments.filter((c) => !c.parent_comment_id);
  return (
    <>
      {roots.length ? roots.map((r) => (
        <div key={r.id} className="thread">
          <Comment c={r} />
          <div className="replies">
            {comments.filter((c) => c.parent_comment_id === r.id).map((c) => <Comment key={c.id} c={c} />)}
            <details><summary className="muted">Reply</summary>
              <Form op="addComment" hidden={{ task_id: taskId, parent_comment_id: r.id }} reset className="stack mt-2">
                <textarea className="input" name="comment_text" rows={2} aria-label="Reply" />
                <div><Submit kind="quiet">Post reply</Submit></div>
              </Form>
            </details>
          </div>
        </div>
      )) : <Empty>No discussion yet.</Empty>}
      {canStart && (
        <Form op="addComment" hidden={{ task_id: taskId }} reset className="stack split">
          <label className="field">New comment<textarea className="input" name="comment_text" rows={3} placeholder="Instructions, feedback, a question or a review note" /></label>
          <label className="field">About <small>optional</small>
            <select className="input" name="refers_to" defaultValue=""><option value="">General</option>{Object.entries(COMMENT_REFERS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <p className="muted">Everyone on the task is told. A comment doesn&apos;t approve, send back or change anything{isCreative ? "; it is linked to the version under review" : ""}.</p>
          <div><Submit kind="quiet">Post comment</Submit></div>
        </Form>
      )}
    </>
  );
}
