"use client";
import { createContext, useContext, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { run, type Reply } from "@/app/actions";
import type { OpName } from "@/lib/services";

const Pending = createContext(false);

export function Form({
  op, action, hidden = {}, reset, confirm, className = "stack", children,
}: {
  op?: OpName;
  action?: (fd: FormData) => Promise<Reply>;
  hidden?: Record<string, string | number | null | undefined>;
  reset?: boolean;
  confirm?: string;
  className?: string;
  children: React.ReactNode;
}) {
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const router = useRouter();
  const box = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (error) box.current?.focus();
  }, [error]);

  // Submitting by hand, not with <form action>, because React clears an action form even when the server refuses it.
  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (pending || (confirm && !window.confirm(confirm))) return;
    const form = e.currentTarget;
    const fd = new FormData(form, (e.nativeEvent as SubmitEvent).submitter);
    setError("");
    start(async () => {
      try {
        const r = action ? await action(fd) : await run(String(fd.get("op") ?? op), fd);
        if (r.error) return setError(r.error);
        if (r.message) window.dispatchEvent(new CustomEvent("toast", { detail: r.message }));
        if (reset) form.reset();
        if (r.redirect) router.push(r.redirect);
      } catch {
        setError("Couldn't reach the server. What you typed is still here, so try again.");
      }
    });
  }
  return (
    <form onSubmit={submit} className={className} noValidate>
      {Object.entries(hidden).map(([k, v]) => v != null && <input key={k} type="hidden" name={k} value={v} />)}
      <Pending.Provider value={pending}>{children}</Pending.Provider>
      {error && <p ref={box} tabIndex={-1} role="alert" className="error">{error}</p>}
    </form>
  );
}

export function Submit({ children, op, kind = "primary" }: { children: React.ReactNode; op?: OpName; kind?: "primary" | "quiet" | "danger" }) {
  const pending = useContext(Pending);
  const [clicked, setClicked] = useState(false);
  useEffect(() => { if (!pending) setClicked(false); }, [pending]);
  // The button that was pressed shows it is working; others in the same form are only disabled.
  return (
    <button className={`btn btn-${kind}`} disabled={pending} aria-busy={pending && clicked} name={op ? "op" : undefined} value={op} onClick={() => setClicked(true)}>
      {pending && clicked && <i className="spin" aria-hidden />}{children}
    </button>
  );
}

export function Toaster() {
  const [msg, setMsg] = useState("");
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const show = (e: Event) => {
      setMsg((e as CustomEvent<string>).detail);
      clearTimeout(timer);
      timer = setTimeout(() => setMsg(""), 4500);
    };
    window.addEventListener("toast", show);
    return () => {
      window.removeEventListener("toast", show);
      clearTimeout(timer);
    };
  }, []);
  return <div role="status" className={msg ? "toast" : ""}>{msg}</div>;
}

export function BranchSwitcher({ branches, selected, action }: {
  branches: { id: number; name: string }[]; selected: number | null; action: (fd: FormData) => Promise<Reply>;
}) {
  const [pending, start] = useTransition();
  return (
    <select
      aria-label="Branch" className="input switcher" disabled={pending} value={selected ?? ""}
      onChange={(e) => {
        const fd = new FormData();
        fd.set("branch", e.target.value);
        start(async () => void (await action(fd)));
      }}
    >
      <option value="">All branches</option>
      {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
    </select>
  );
}

/** Time since `since`, ticking. Empty until mounted, because the server's clock would not match. */
export function Elapsed({ since }: { since: string }) {
  const [now, setNow] = useState(0);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, []);
  const s = now ? Math.max(0, Math.floor((now - +new Date(since)) / 1000)) : 0;
  const pad = (n: number) => String(n).padStart(2, "0");
  return <span className="tnum">{now ? `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}` : ""}</span>;
}

export function PrintButton() {
  return <button type="button" className="btn btn-primary" onClick={() => window.print()}>Save as PDF</button>;
}
