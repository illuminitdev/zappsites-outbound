import { readFile } from "node:fs/promises";
import path from "node:path";
import { env } from "@/lib/env";

/** Report look: the ZappSites navy of the logo badge and the brand orange. */
export const THEME = {
  navy: "#131a2a",
  navySoft: "#1f2940",
  orange: "#f7931e",
  orangeText: "#c25e00",
  orangeTint: "#fff4e6",
  ink: "#1f2937",
  muted: "#6b7280",
  line: "#e5e7eb",
  zebra: "#f8fafc",
  page: "#ffffff",
  good: "#047857",
  bad: "#b42318",
} as const;

/** Light-on-dark ZappSites logo (900×362), for the navy header. Read from /public, or fetched from the app if the file isn't bundled. */
export const LOGO = { width: 900, height: 362 };
let logo: Promise<Buffer | null> | null = null;
export function loadLogo(): Promise<Buffer | null> {
  logo ??= readFile(path.join(process.cwd(), "public", "zappsites-logo-light.png")).catch(async () => {
    try {
      const res = await fetch(`${env.appUrl}/zappsites-logo-light.png`);
      return res.ok ? Buffer.from(await res.arrayBuffer()) : null;
    } catch {
      return null;
    }
  });
  return logo;
}

/** A colour mixed with white: `amount` 0 = white, 1 = the colour. For soft fills behind dark text. */
export function tint(hex: string, amount: number): string {
  const n = parseInt(hex.slice(1), 16);
  const mix = (c: number) => Math.round(255 - (255 - c) * amount).toString(16).padStart(2, "0");
  return `#${mix((n >> 16) & 255)}${mix((n >> 8) & 255)}${mix(n & 255)}`;
}
