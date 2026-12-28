// Screenshots every mockup. Run: node docs/design/mockups/shoot.mjs [outDir] [name filter]
import { createRequire } from "node:module";
import { readdirSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
const { chromium } = createRequire(import.meta.url)("playwright");
const dir = fileURLToPath(new URL("./", import.meta.url));
const out = process.argv[2] ?? dir + "../screenshots/", only = process.argv[3] ?? "";
mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
let bad = 0;
const jobs = [];
for (const f of readdirSync(dir).filter((f) => f.endsWith(".html") && f !== "forward.html" && f.includes(only)))
  for (const [w, scheme, zoom] of [[390, "dark"], [390, "light"], [320, "dark"], [320, "light"], [430, "dark"], [430, "light"], [390, "dark", 200], [320, "light", 200]]) jobs.push([f, w, scheme, zoom]);
const work = async () => {
  for (let job; (job = jobs.shift());) {
    const [f, w, scheme, zoom] = job;
    const page = await browser.newPage({ viewport: { width: w, height: 844 }, colorScheme: scheme, deviceScaleFactor: 2, reducedMotion: "reduce" });
    await page.goto("file://" + dir + f);
    if (zoom) await page.addStyleTag({ content: `html{font-size:${zoom}%}` });
    await page.evaluate(() => document.fonts.ready);
    const r = await page.evaluate(() => {
      const small = [...document.querySelectorAll("button, input")].filter((b) => { const q = b.getBoundingClientRect(); return q.width && (q.height < 47.5 || q.width < 47.5); }).map((b) => b.textContent);
      const spill = [...document.querySelectorAll(".txt")].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent);
      const split = [...document.querySelectorAll(".dest, h1, h2")].flatMap((e) => { // a word broken across lines
        const out = [], walk = document.createTreeWalker(e, 4);
        for (let n; (n = walk.nextNode()); ) for (const m of n.data.matchAll(/[A-Za-z0-9]+/g)) {
          const range = document.createRange(); range.setStart(n, m.index); range.setEnd(n, m.index + m[0].length);
          if (new Set([...range.getClientRects()].map((q) => Math.round(q.top))).size > 1) out.push(m[0]);
        }
        return out; });
      const cut = [...document.querySelectorAll("main *")].filter((e) => !e.closest(".vh") && e.getBoundingClientRect().right > innerWidth + 1).map((e) => e.className || e.tagName);
      return { over: document.documentElement.scrollWidth - innerWidth, small, cut, spill, split };
    });
    if (r.over > 0 || r.small.length || r.cut.length || r.spill.length || r.split.length) { bad++; console.log(f, w, scheme, zoom ?? "", JSON.stringify(r)); }
    const name = `${out}/${f.replace(".html", "")}-${w}-${scheme}${zoom ? "-text200" : ""}`;
    if (f.startsWith("01") && !zoom) await page.screenshot({ path: `${name}-fold.png` });
    await page.addStyleTag({ content: ".bar{position:static!important}" }); // so it does not cover the page in a full-length picture
    await page.screenshot({ path: `${name}.png`, fullPage: true });
    await page.close();
  }
};
await Promise.all(Array.from({ length: 6 }, work));
await browser.close();
console.log(bad ? `${bad} problems` : "No overflow, no small targets");
