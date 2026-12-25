/** @vitest-environment node */
import { existsSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import manifest from "./manifest";

/** ADR-162: installable icons are complete (SVG, 192/512 PNG, maskable) and every file exists. */
describe("web app manifest icons", () => {
  it("lists SVG, 192/512 PNG and maskable icons that all resolve under public/", () => {
    const icons = manifest().icons ?? [];
    const has = (src: string, sizes: string, purpose: string, type: string) =>
      icons.some(
        (icon) =>
          icon.src === src &&
          icon.sizes === sizes &&
          icon.purpose === purpose &&
          icon.type === type,
      );

    expect(has("/icon.svg", "any", "any", "image/svg+xml")).toBe(true);
    expect(has("/icon-192.png", "192x192", "any", "image/png")).toBe(true);
    expect(has("/icon-512.png", "512x512", "any", "image/png")).toBe(true);
    expect(has("/icon-maskable-512.png", "512x512", "maskable", "image/png")).toBe(true);
    for (const icon of icons) {
      expect(existsSync(join(process.cwd(), "public", icon.src)), icon.src).toBe(true);
    }
  });
});
