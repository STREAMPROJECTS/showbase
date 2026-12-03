// Capture the normal store against a disposable local platform and account.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { freePort, processFor } from "../tests/stand.mjs";

const out = "docs/product-ux";
await mkdir(out, {recursive:true});
const data = await mkdtemp(join(tmpdir(),"showbase-product-review-"));
const port = await freePort();
const origin = `http://127.0.0.1:${port}`;
const platform = processFor("scripts/alpha-server.mjs", {
 ...process.env, SHOWBASE_PLATFORM_PORT:String(port), SHOWBASE_PLATFORM_DATA:data
});
let browser;
try {
 await platform.ready("alpha_ready");
 browser = await chromium.launch({channel:"chrome"});
 const page = await browser.newPage({viewport:{width:1440,height:900}, reducedMotion:"reduce"});
 const audit = await readFile(createRequire(import.meta.url).resolve("axe-core/axe.min.js"),"utf8");
 const results = [];
 const errors = [];
 page.on("pageerror",error => errors.push(error.message));
 async function visit(route, title) {
  await page.goto(origin+"/#"+route);
  await page.getByRole("heading",{name:title,level:1,exact:true}).waitFor();
 }
 async function capture(name) {
  await page.evaluate(async () => {
   await document.fonts.ready;
   await Promise.all([...document.images].map(image => image.decode().catch(()=>{})));
  });
  assert(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),name+" overflows");
  assert(await page.evaluate(()=>document.fonts.check('14px "Geist Variable"', "Игры")),"Geist font unavailable");
  await page.screenshot({path:join(out,name+".png")});
  await page.evaluate(audit);
  const report = await page.evaluate(async () => (await window.axe.run(document,{
   runOnly:{type:"tag",values:["wcag2a","wcag2aa","wcag21a","wcag21aa","wcag22aa"]}
  })).violations.map(v=>({id:v.id,targets:v.nodes.map(n=>n.target)})));
  results.push({screen:name,violations:report});
 }
 await visit("home","Игровая площадка");
 await page.locator(".live-empty").waitFor();
 for (const [width,height] of [[1440,900],[1920,1080],[1280,720],[390,844]]) {
  await page.setViewportSize({width,height});
  await capture("home-"+width);
 }
 await page.setViewportSize({width:1440,height:900});
 for (const [route,title,name] of [
  ["catalog","Каталог игр","catalog"],["game/showbase.test-game","Счётчик","game"],
  ["lobbies","Лобби","lobbies"],["streams","Сейчас в эфире","streams"],
  ["streamer/absent","Профиль стримера","streamer-unlisted"],
  ["login","Вход в Showbase","login"],["developers","Разработчикам","developers"]
 ]) {
  await visit(route,title);
  if (route === "streams") await page.locator(".live-empty").waitFor();
  await capture(name);
 }
 await visit("register","Регистрация");
 await page.getByLabel("Имя",{exact:true}).fill("Ведущий");
 await page.getByLabel("Электронная почта").fill(randomUUID()+"@example.invalid");
 await page.getByLabel("Пароль").fill(randomUUID());
 await page.getByRole("button",{name:"Создать аккаунт"}).click();
 await page.getByRole("heading",{name:"Профиль",exact:true}).waitFor();
 await capture("profile");
 await visit("game/showbase.test-game","Счётчик");
 await page.getByRole("button",{name:"Добавить в библиотеку"}).click();
 await page.getByRole("link",{name:"В библиотеке",exact:true}).click();
 await page.getByRole("heading",{name:"Счётчик"}).waitFor();
 await capture("library");
 await writeFile(join(out,"web-audit.json"), JSON.stringify({browser:browser.version(),results,errors},null,2)+"\n");
 assert.deepEqual(errors,[]);
 assert(results.every(row=>row.violations.length===0),"See web-audit.json");
} finally {
 await browser?.close();
 await platform.stop();
 await rm(data,{recursive:true,force:true});
}
