// 16px line icons, named by page or by type of work.
const PATHS = {
  executive: "M2 13V7l4 3 4-7 4 5v5z",
  control: "M2 7.5 8 2.5l6 5V14H9.5v-4h-3v4H2z",
  today: "M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2zM8 5v3.2l2 1.3",
  approvals: "M3 8.5 6.5 12 13 4.5",
  projects: "M2 4h4l1.5 2H14v7H2z",
  tasks: "M6 4h8M6 8h8M6 12h8M2.5 4h.5M2.5 8h.5M2.5 12h.5",
  shoots: "M2 5h8v7H2zM10 7.5l4-2v6l-4-2z",
  meetings: "M2.5 3.5h11v10h-11zM2.5 6.5h11M5.5 2v3M10.5 2v3",
  market: "M7 2.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9zM10.5 10.5 14 14",
  branches: "M3 14V3h6v11M9 6.5h4V14M2 14h12M5 6h2M5 9h2",
  reports: "M3 13.5V9M8 13.5v-11M13 13.5V6",
  team: "M6 3a2.3 2.3 0 1 0 0 4.6A2.3 2.3 0 0 0 6 3zM1.8 13c.3-2.4 1.9-3.6 4.2-3.6s3.9 1.2 4.2 3.6M10.5 3.3a2.2 2.2 0 0 1 0 4M12 9.7c1.3.5 2 1.6 2.2 3.3",
  menu: "M2 4h12M2 8h12M2 12h12",
  bell: "M4 11V7a4 4 0 0 1 8 0v4l1 1.5H3zM6.5 14h3",
  plus: "M8 3v10M3 8h10",
  routines: "M3 7a5 5 0 0 1 9-2.5M12 2v3H9M13 9a5 5 0 0 1-9 2.5M4 14v-3h3",
  comment: "M2.5 3h11v8H7l-3 2.5V11H2.5z",
  alert: "M8 2.5 14.5 13.5h-13zM8 6.5v3.2M8 11.5v.1",
  brief: "M4 2h5.5L12.5 5v9H4zM6.5 8h4M6.5 10.8h4",
  copy: "M3 13l.7-3L11 2.7 13.3 5 6 12.3zM9.5 4.2l2.3 2.3",
  design: "M2 3h12v10H2zM2 11l3.5-3.5 3 3 2-2L14 12M10.8 6h.1",
  edit: "M2 3.5h12v9H2zM5 3.5v9M11 3.5v9M2 8h12",
  social: "M12 5.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM4 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM12 14.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM5.8 7l4.4-2.5M5.8 9l4.4 2.5",
  ads: "M2.5 6.5v3h2.5l6 3.5V3L5 6.5zM13.3 6.3a2.5 2.5 0 0 1 0 3.4M5.5 9.7 6.5 13.5",
  directory: "M8 14s4.5-4 4.5-7.5a4.5 4.5 0 0 0-9 0C3.5 10 8 14 8 14zM8 5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z",
  seo_publish: "M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2zM2 8h12M8 2c2 1.8 2.5 4 2.5 6S10 12.2 8 14c-2-1.8-2.5-4-2.5-6S6 3.8 8 2z",
};
const ALIAS: Record<string, keyof typeof PATHS> = {
  shoot: "shoots", meeting: "meetings", audit: "market", approval: "approvals", scope: "approvals", note: "tasks", "tasks/new": "plus",
};

export const Icon = ({ name }: { name: string }) => (
  <svg className="icon" viewBox="0 0 16 16" aria-hidden><path d={PATHS[(ALIAS[name] ?? name) as keyof typeof PATHS] ?? PATHS.tasks} /></svg>
);
