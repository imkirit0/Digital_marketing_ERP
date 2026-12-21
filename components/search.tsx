"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Icon } from "./icon";

export type Hit = { kind: string; title: string; sub: string; href: string };

/** Ctrl K: jump to a page, project, task or meeting. */
export function Search({ pages }: { pages: Hit[] }) {
  const box = useRef<HTMLDialogElement>(null);
  const router = useRouter();
  const [term, setTerm] = useState("");
  const [found, setFound] = useState<{ term: string; hits: Hit[]; failed?: boolean }>({ term: "", hits: [] });
  const [at, setAt] = useState(0);
  const text = term.trim();

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (!box.current?.open) box.current?.showModal();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  useEffect(() => {
    if (text.length < 2) return;
    const stop = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const r = await fetch(`/search?q=${encodeURIComponent(text)}`, { signal: stop.signal });
        if (!r.ok) throw new Error(r.statusText);
        setFound({ term: text, hits: await r.json() });
      } catch {
        if (!stop.signal.aborted) setFound({ term: text, hits: [], failed: true });
      }
    }, 150);
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [text]);

  const hits = [
    ...pages.filter((p) => p.title.toLowerCase().includes(text.toLowerCase())),
    ...(text.length > 1 ? found.hits : []),
  ];
  const waiting = text.length > 1 && found.term !== text;
  const pick = Math.min(at, hits.length - 1);
  const go = (h?: Hit) => {
    if (!h) return;
    box.current?.close();
    router.push(h.href);
  };
  return (
    <>
      <button type="button" className="search-open" aria-label="Search" aria-keyshortcuts="Control+K" onClick={() => box.current?.showModal()}>
        <Icon name="market" /><span>Search</span><kbd>Ctrl K</kbd>
      </button>
      <dialog ref={box} className="search" aria-label="Search" onClose={() => { setTerm(""); setAt(0); }} onClick={(e) => e.target === box.current && box.current.close()}>
        <div>
          <div className="search-box"><Icon name="market" />
            <input
              autoFocus role="combobox" aria-label="Search pages, projects, tasks and meetings" aria-expanded aria-controls="hits" aria-activedescendant={hits.length ? `hit${pick}` : undefined}
              placeholder="Search pages, projects, tasks and meetings" value={term} onChange={(e) => { setTerm(e.target.value); setAt(0); }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  if (hits.length) setAt((pick + (e.key === "ArrowDown" ? 1 : hits.length - 1)) % hits.length);
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  if (!waiting) go(hits[pick]);
                }
              }}
            /><button type="button" className="btn btn-quiet" onClick={() => box.current?.close()}>Close</button>
          </div>
          <ul id="hits" role="listbox" aria-label="Results">
            {hits.map((h, i) => (
              <li key={h.href + h.kind} id={`hit${i}`} role="option" aria-selected={i === pick} ref={(el) => { if (i === pick && at) el?.scrollIntoView({ block: "nearest" }); }}
                onMouseMove={() => i !== pick && setAt(i)} onClick={() => go(h)}>
                <span className="tile"><Icon name={h.kind} /></span><span className="grow"><b>{h.title}</b><small>{h.sub}</small></span>
              </li>
            ))}
          </ul>
          <p role="status" className="muted">{waiting ? "Searching" : hits.length ? "" : found.failed ? "Search isn't working right now. Try again." : "Nothing matches that. Try part of a project or branch name."}</p>
        </div>
      </dialog>
    </>
  );
}
