import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { freePort, processFor } from "../tests/stand.mjs";

const [out, mode] = process.argv.slice(2);
assert(out, "Pass a directory for the screenshots");
await mkdir(out, { recursive: true });
const baseline = mode === "--baseline";
const local = !baseline && mode !== "--public";
const data = await mkdtemp(join(tmpdir(), "showbase-layout-"));
const port = local ? await freePort() : 0;
const origin = local ? "http://127.0.0.1:" + port : "https://showbase-swart.vercel.app";
const server = local ? processFor("scripts/alpha-server.mjs", {
 ...process.env, SHOWBASE_PLATFORM_PORT: String(port), SHOWBASE_PLATFORM_DATA: data,
 SHOWBASE_ALPHA_LOBBY_FILE: join(data, "rooms.json"),
}) : null;
const routes = ["", "catalog", "game/lotomal", "game/wheel-show", "game/showbase.test-game",
 "streams", "streamer/42", "lobbies", "library", "login", "profile", "download", "developers", "settings", "missing"];
let browser;
try {
 await server?.ready("alpha_ready");
 browser = await chromium.launch({channel:"chrome"});
 const page = await browser.newPage({reducedMotion:"reduce"});
 const errors = [];
 page.on("pageerror", e => errors.push(e.message));
 const sizes = [];
 await page.goto(origin + "/#home");
 await page.locator('main[aria-busy="false"]').waitFor();
 if (!baseline) assert.equal(page.url(), origin + "/");
 for (const width of [320,360,390,600,768,900,901,1024,1180,1280,1440,1920,2560]) {
  await page.setViewportSize({width,height:900});
  await page.evaluate(()=>document.fonts.ready);
  await page.locator("#query").focus();
  const row = await page.evaluate(()=>{
   const field = document.querySelector("#query"), style = getComputedStyle(field);
   const ctx = document.createElement("canvas").getContext("2d");
   ctx.font = style.fontSize + " " + style.fontFamily;
   const labelWidth = ctx.measureText(field.placeholder).width;
   const fieldWidth = field.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
   const search = document.querySelector("#search").getBoundingClientRect();
   const login = document.querySelector("#account-link").getBoundingClientRect();
   return {width:innerWidth,fieldWidth,labelWidth,clearance:login.left-search.right,
    pageWidth:document.documentElement.scrollWidth};
  });
  sizes.push(row);
  if (!baseline) assert(row.fieldWidth >= row.labelWidth + 4 && row.clearance>=0 && row.pageWidth===width,JSON.stringify(row));
 }
 for (const [width,height] of [[1440,900],[390,844]]) {
  await page.setViewportSize({width,height});
  for (const route of routes) {
   await page.goto(origin + "/" + (route ? "#" + route : ""));
   await page.locator('main[aria-busy="false"]').waitFor();
   await page.locator("main h1,main h2").first().waitFor();
   await page.getByText(/^(Проверяем эфиры|Ищем активные комнаты)…$/).first().waitFor({state:"hidden"});
   await page.evaluate(async()=>{await document.fonts.ready; await Promise.all([...document.images].map(i=>i.decode().catch(()=>{})));});
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),route+" overflows at "+width);
   await page.screenshot({path:join(out,(route || "home").replaceAll("/","-")+"-"+width+".png"),mask:[page.locator(".lobby,.stream-card,.channel-status")],maskColor:"#29292e"});
  }
 }
 await page.goto(origin + "/#catalog");
 await page.locator("header .brand").click();
 await page.getByRole("heading",{name:"Игровая площадка"}).waitFor();
 if (!baseline) assert.equal(page.url(),origin+"/");
 await page.goBack();
 await page.getByRole("heading",{name:"Каталог игр"}).waitFor();
 await page.goForward();
 await page.getByRole("heading",{name:"Игровая площадка"}).waitFor();
 const field = page.locator("#query");
 await page.keyboard.press("/");
 await field.fill("Lotomal");
 await page.locator("#results").getByRole("heading",{name:"Lotomal"}).waitFor();
 if (!baseline) {
  await page.goBack();
  await page.getByRole("heading",{name:"Игровая площадка"}).waitFor();
  assert.equal(page.url(),origin+"/");
  await page.goto(origin+"/#catalog");
  const soon = page.getByRole("button",{name:"Скоро",exact:true});
  await soon.focus();
  await page.keyboard.press("Enter");
  assert(await soon.evaluate(el=>el===document.activeElement && el.getAttribute("aria-pressed")==="true"));
  await page.locator("#results").getByRole("heading",{name:"Wheel Show"}).waitFor();
  assert.equal(await page.locator("#results").getByRole("heading",{name:"Lotomal"}).count(),0);
 }
 assert.deepEqual(errors,[]);
 await writeFile(join(out,"review.json"),JSON.stringify({origin,browser:browser.version(),sizes,routes,errors},null,2)+"\n");
 console.log("PASS",routes.length,"screens in two sizes;",sizes.length,"header widths; back, forward and search");
} finally { await browser?.close(); await server?.stop(); await rm(data,{recursive:true,force:true}); }
