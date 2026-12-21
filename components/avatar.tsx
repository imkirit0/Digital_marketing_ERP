const COLOURS = ["#0b2a55", "#1257b8", "#4a7a0c", "#9c4a1a", "#0b6e74", "#8f2d56", "#5b4b9a", "#7a5c00"];

/** Decorative initial; always shown beside the name, so screen readers skip it. */
export function Avatar({ name }: { name: string }) {
  const n = [...name].reduce((s, c) => s + c.charCodeAt(0), 0);
  return <i className="avatar" aria-hidden style={{ background: COLOURS[n % COLOURS.length] }}>{name[0]}</i>;
}
