import type { IconName } from "./types";

/**
 * 内置图标白名单（24×24 viewBox）。
 * 不引入运行时图标库：新增图标 = 改这张表 + 白名单，不改 DSL。
 */
const PATHS: Record<IconName, string> = {
  "arrow-up": "M12 19V5 M5 12l7-7 7 7",
  "arrow-right": "M5 12h14 M13 5l7 7-7 7",
  "arrow-down": "M12 5v14 M19 12l-7 7-7-7",
  check: "M20 6 9 17l-5-5",
  close: "M18 6 6 18 M6 6l12 12",
  clock: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z M12 6v6l4 2",
  brain:
    "M9 3a3 3 0 0 0-3 3 3 3 0 0 0-1 5.8A3 3 0 0 0 7 17a3 3 0 0 0 5 1V3.5A2.5 2.5 0 0 0 9 3z M15 3a3 3 0 0 1 3 3 3 3 0 0 1 1 5.8A3 3 0 0 1 17 17a3 3 0 0 1-5 1",
  target:
    "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z M12 18a6 6 0 1 0 0-12 6 6 0 0 0 0 12z M12 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4z",
  spark: "M12 2v4 M12 18v4 M2 12h4 M18 12h4 M5 5l3 3 M16 16l3 3 M19 5l-3 3 M8 16l-3 3",
  book: "M4 19.5A2.5 2.5 0 0 1 6.5 17H20 M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z",
  chart: "M3 3v18h18 M7 15l4-4 3 3 5-6",
  users:
    "M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2 M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M23 21v-2a4 4 0 0 0-3-3.87 M16 3.13A4 4 0 0 1 19 7a4 4 0 0 1-3 3.87",
  warning: "M12 2 1 21h22L12 2z M12 9v6 M12 18h.01",
  lightbulb: "M9 18h6 M10 22h4 M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z",
  heart:
    "M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8z",
  globe:
    "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z M2 12h20 M12 2a15 15 0 0 1 0 20 15 15 0 0 1 0-20z",
  play: "M6 3l14 9-14 9V3z",
  "trend-up": "M3 17l6-6 4 4 8-8 M17 7h4v4",
  "trend-down": "M3 7l6 6 4-4 8 8 M17 17h4v-4",
  link: "M10 13a5 5 0 0 0 7 0l2-2a5 5 0 0 0-7-7l-1 1 M14 11a5 5 0 0 0-7 0l-2 2a5 5 0 0 0 7 7l1-1",
  lock: "M5 11h14v10H5z M8 11V7a4 4 0 0 1 8 0v4",
  search: "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z M21 21l-4.3-4.3",
};

export const ICON_NAMES = Object.keys(PATHS) as IconName[];

export function iconPath(name: IconName): string {
  return PATHS[name] ?? "M12 12h.01";
}
