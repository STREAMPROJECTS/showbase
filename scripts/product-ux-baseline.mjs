import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";

const origin = "https://showbase-swart.vercel.app";
const out = process.argv[2] || "artifacts/screenshots/production";
await mkdir(out, { recursive:true });
const browser = await chromium.launch({channel:"chrome"});
try {
 const page = await browser.newPage();
 const response = await page.request.get(origin + "/build-manifest.json");
 assert.equal(response.status(),200);
 const { version, commit, channel } = await response.json();
 assert.equal(channel,"production");
 assert.match(commit,/^[0-9a-f]{40}$/);
 await writeFile(join(out,"production.json"),JSON.stringify({ version, commit, origin }, null, 2)+"\n");
 for(const [route, title, width, height, name] of [
  ["home","Игровая площадка",1440,900,"home"],
  ["home","Игровая площадка",390,844,"mobile"],
  ["catalog","Каталог игр",1440,900,"catalog"],
  ["game/lotomal","Lotomal",1440,900,"game"]
 ]) {
  await page.setViewportSize({width,height});
  await page.goto(origin + "/#" + route);
  await page.getByRole("heading",{level:1,name:title,exact:true}).waitFor();
  await page.evaluate(async()=>{
   await document.fonts.ready;
   await Promise.all([...document.images].map(image=>image.decode().catch(()=>{})));
  });
  await page.screenshot({path:join(out,name+".png"),mask:[page.locator(".lobby code")]});
 }
 console.log(version,commit);
} finally { await browser.close(); }
