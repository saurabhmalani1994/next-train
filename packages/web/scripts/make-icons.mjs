// Renders the PNG icons from icon.svg with the preinstalled Chromium. Run only when the art changes.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const { chromium } = createRequire(import.meta.url)("playwright");
const dir = new URL("../public/icons/", import.meta.url);
const svg = readFileSync(new URL("icon.svg", dir), "utf8");
const browser = await chromium.launch();
const page = await browser.newPage();
for (const [name, size] of [["icon-180", 180], ["icon-192", 192], ["icon-512", 512], ["icon-maskable-512", 512]]) {
  await page.setViewportSize({ width: size, height: size });
  // The art already sits inside the maskable safe zone, on a full-bleed background.
  await page.setContent(`<style>body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
  await page.screenshot({ path: fileURLToPath(new URL(`${name}.png`, dir)) });
}
await browser.close();
