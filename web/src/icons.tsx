import { useId } from "react";
import logos from "./logos.json";
import type { ProviderId } from "./types.ts";

/** Line icons on a 24 grid, drawn for this app. */
const PATHS = {
  today: "M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M18.4 5.6 17 7M7 17l-1.4 1.4M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z",
  library: "M5 4h4v16H5zM9 4h4v16H9zM14.5 5l3.8-1 3.9 15.4-3.8 1z",
  notebook: "M6 3h12a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H6zM6 3v18M10 8h5M10 12h5",
  workshop: "M14.5 5.5a4 4 0 0 0-5.3 5L3.5 16.2a1.8 1.8 0 0 0 0 2.6l1.7 1.7a1.8 1.8 0 0 0 2.6 0l5.7-5.7a4 4 0 0 0 5-5.3l-2.7 2.7-2.6-.6-.6-2.6z",
  settings: "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19.4 14a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-2.7 1.2V20a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-2.8-1.2l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.6 1.6 0 0 0 3.5 13.3H3.4a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.2-2.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 2.7-1.2V2.4a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 2.7 1.2l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0 1.2 2.8h.1a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5.7z",
  plus: "M12 5v14M5 12h14", close: "M6 6l12 12M18 6 6 18", check: "M5 12.5l4.5 4.5L19 7.5", up: "M12 19V5M6 11l6-6 6 6", stop: "M7 7h10v10H7z",
  map: "M6 4a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM18 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM6 16a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM6 8v8M8 6h4a4 4 0 0 1 4 4v2M8 18h4a4 4 0 0 0 4-4",
  reader: "M12 6.5C10 5 7 4.5 3.5 4.5v14c3.5 0 6.5.5 8.5 2 2-1.5 5-2 8.5-2v-14C17 4.5 14 5 12 6.5zM12 6.5v14",
  chevron: "M9 6l6 6-6 6", down: "M6 9l6 6 6-6", image: "M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15.5 9.5v.01", search: "M11 5a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM20 20l-4.5-4.5",
  refresh: "M19.5 11.5a7.5 7.5 0 1 0-2.2 5.8M20 5v6h-6",
  link: "M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1", clock: "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM12 8v4l3 2",
  eye: "M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z", lock: "M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3",
  edit: "M4 20l1-4L16 5l3 3L8 19zM14 7l3 3", trash: "M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13", undo: "M9 7 4 12l5 5M4 12h10a6 6 0 0 1 6 6", flag: "M5 21V4h13l-2.5 4.5L18 13H5",
  spark: "M12 3l1.8 5.7L19.5 10.5l-5.7 1.8L12 18l-1.8-5.7L4.5 10.5l5.7-1.8zM19 16v4M17 18h4", wide: "M4 9V4h5M20 15v5h-5M4 4l6 6M20 20l-6-6", video: "M4 6h16v12H4zM10.5 9.5v5l4-2.5z",
  doc: "M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6", dots: "M5.5 11.4v1.2M12 11.4v1.2M18.5 11.4v1.2M4.9 12h1.2M11.4 12h1.2M17.9 12h1.2", pane: "M4 5h16v14H4zM14 5v14", info: "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM12 11v5M12 8v.01", help: "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM9.7 10a2.3 2.3 0 1 1 3.4 2c-.7.4-1.1.9-1.1 1.7M12 16.2v.01", bolt: "M13 3 5 13.5h6L10 21l8-10.5h-6z",
  list: "M9 6h11M9 12h11M9 18h11M4.5 6v.01M4.5 12v.01M4.5 18v.01", quote: "M5 11h5v6H5zM5 11c0-3 1.2-4.6 3.6-5M14 11h5v6h-5zM14 11c0-3 1.2-4.6 3.6-5", cards: "M4 8h12v12H4zM8 8V4h12v12h-4", chart: "M4 20h16M7 20v-7M12 20V6M17 20v-10",
  pin: "M9 4h6l-1 6 3 3H7l3-3zM12 13v7", keys: "M3 7h18v10H3zM7 10.5v.01M10.5 10.5v.01M14 10.5v.01M17.5 10.5v.01M8 14h8", tool: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM16.5 13v7M13 16.5h7", format: "M5 6V4h14v2M12 4v16M9 20h6", back: "M19 12H5M11 6l-6 6 6 6",
  chat: "M4 5h16v11H11l-5 4v-4H4z", teach: "M3 5h18v10H3zM12 15v2M7 21l5-4 5 4M7.5 9h6M7.5 12h3", graph: "M12 3a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM5 16a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM19 16a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM10.9 6.8 6 16.2M13.1 6.8 18 16.2M7 18h10",
  clip: "M19.5 11.5 12 19a4.6 4.6 0 0 1-6.5-6.5l8-8a3 3 0 0 1 4.3 4.3l-8 8a1.5 1.5 0 0 1-2.2-2.1L15 7.3", mark: "M9 14l-3 3v3h4l2-2M9 14l7.5-9.5 4 3.5L12 18zM4 21h7", speak: "M4 10v4h3.5L12 18V6L7.5 10zM15 9.5a3.5 3.5 0 0 1 0 5M17.5 7a7 7 0 0 1 0 10", mic: "M12 4a2.5 2.5 0 0 0-2.5 2.5v5a2.5 2.5 0 0 0 5 0v-5A2.5 2.5 0 0 0 12 4zM6 11.5a6 6 0 0 0 12 0M12 17.5V21",
  pen: "M4 20c3-6 4 1 7-3s-3-6 0-9 5 2 9-4", book: "M5 4.5A2.5 2.5 0 0 1 7.5 3H19v15H7.5A2.5 2.5 0 0 0 5 20.5zM5 20.5A1.5 1.5 0 0 0 6.5 21H19v-3", list2: "M4 7h16M4 12h16M4 17h10", left: "M15 6l-6 6 6 6", scale: "M12 4v16M5 20h14M4 8h16M7 8l-3 6h6zM17 8l-3 6h6z",
  bulb: "M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2V16h5v-.1c0-.8.4-1.5 1-2A6 6 0 0 0 12 3z",
} as const;
export type IconName = keyof typeof PATHS;
export const Icon = ({ name, size = 16 }: { name: IconName; size?: number }) => (
  <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={PATHS[name]} /></svg>
);

export const Brand = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="40 24 112 150" fill="none" strokeWidth="19" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path stroke="var(--brand)" d="M62 76a34 34 0 1 1 50 30c-10 6-16 12-16 24" /><path stroke="var(--brand2)" d="M96 158v.01" />
  </svg>
);

/** OMP stands for Oh My Pi, so a letter pi stands for it here. */
const PI = "M3 7.6C4.2 5.3 5.9 4.5 8.3 4.5H21v2.9h-4.1l-.5 8.3c-.1 1.1.3 1.6 1.1 1.6.5 0 1-.2 1.5-.5l.7 2.2c-.9.7-2 1-3.2 1-2.3 0-3.3-1.3-3.2-3.6l.5-9h-3.2c-.3 5-1.3 8.7-3.3 12.1H4.1c2.2-3.5 3.3-7.5 3.5-12.1-1.3.1-2 .6-2.7 1.5z";

export function Logo({ provider, size = 14 }: { provider: ProviderId; size?: number }) {
  const id = useId(); // One gradient for each logo: a shared one is gone when its first owner is hidden.
  const fill = { claude: "#d97757", codex: "var(--txt)", antigravity: `url(#${id})`, omp: "var(--blue)" }[provider];
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      {provider === "antigravity" && <defs><linearGradient id={id} x1="4" y1="0" x2="20" y2="0" gradientUnits="userSpaceOnUse">
        {[["#1fae5b", 0], ["#9fc33b", 0.2], ["#fbbc04", 0.38], ["#fc6a35", 0.55], ["#fc413d", 0.68], ["#9b6bd8", 0.84], ["#3186ff", 1]].map(([c, o]) => <stop key={o} offset={o} stopColor={c as string} />)}
      </linearGradient></defs>}
      <path fill={fill} d={provider === "omp" ? PI : logos[provider]} />
    </svg>
  );
}
