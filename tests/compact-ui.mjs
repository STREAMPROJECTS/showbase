import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {mkdir,readFile,writeFile} from "node:fs/promises";
import {chromium} from "playwright-core";

const require=createRequire(import.meta.url);
const origin=process.env.SHOWBASE_DESIGN_URL??"http://127.0.0.1:4376/";
if(new URL(origin).hostname!=="127.0.0.1")throw Error("Use a local preview for fixture tests");
const folder="docs/design-review/compact";
const capture=process.argv.includes("--capture");
const compare=process.argv.includes("--compare");
assert(!(capture&&compare),"Capture and compare are separate runs");
const samples=[
  ["web-1920","home",1920,1080],["web-1440","home",1440,900],["web-1280","home",1280,720],
  ["mobile","home",390,844],["client-1920","client",1920,1080],["client-1280","client",1280,720],
  ["client-125","client",1024,576,1.25],["game","game/lotomal",1440,900],
  ["streams","streams",1440,900],["lobbies","lobbies",1440,900],["auth","auth",1440,900],
  ["settings","client-settings",1280,720],["lab","lab",1440,900],["catalog","catalog",1440,900],
];
const report={screens:[],errors:[]};
const browser=await chromium.launch({channel:process.env.SHOWBASE_BROWSER??"chrome"});
const axeSource=await readFile(require.resolve("axe-core/axe.min.js"),"utf8");
const scan=async page=>{
  await page.evaluate(axeSource);
  return page.evaluate(async()=> (await window.axe.run(document,{runOnly:["wcag2a","wcag2aa","wcag21a","wcag21aa","wcag22aa"]})).violations.map(v=>({id:v.id,targets:v.nodes.map(n=>n.target)})));
};
try{
  await mkdir(folder,{recursive:true});
  for(const [name,route,width,height,dpr=1] of samples){
    const p=await browser.newPage({viewport:{width,height},deviceScaleFactor:dpr,reducedMotion:"reduce"});
    p.on("pageerror",e=>report.errors.push(e.message));
    await p.goto(origin+"#"+route);
    await p.locator("main h1").waitFor();
    await p.evaluate(async()=>{await document.fonts.ready;await Promise.all([...document.images].filter(i=>i.loading!=="lazy"||i.getBoundingClientRect().top<innerHeight).map(i=>i.decode()))});
    const issues=await scan(p);
    const overflow=await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth);
    report.screens.push({name,width,height,dpr,issues,overflow});
    if(compare){
      const expected=await readFile(`${folder}/${name}.png`);
      const actual=await p.screenshot({fullPage:name==="lab",animations:"disabled"});
      const difference=await p.evaluate(async ([first,second])=>{
        async function pixels(encoded){
          const buffer=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));
          const bitmap=await createImageBitmap(new Blob([buffer],{type:"image/png"}));
          const canvas=new OffscreenCanvas(bitmap.width,bitmap.height);
          const ctx=canvas.getContext("2d");ctx.drawImage(bitmap,0,0);
          return {w:bitmap.width,h:bitmap.height,data:ctx.getImageData(0,0,bitmap.width,bitmap.height).data};
        }
        const [a,b]=await Promise.all([pixels(first),pixels(second)]);
        if(a.w!==b.w||a.h!==b.h)return 1;
        let changed=0;
        for(let i=0;i<a.data.length;i+=4){
          if(Math.max(...[0,1,2].map(j=>Math.abs(a.data[i+j]-b.data[i+j])))>12)changed++;
        }
        return changed/(a.w*a.h);
      },[expected.toString("base64"),actual.toString("base64")]);
      assert(difference<0.003,`${name}: ${(difference*100).toFixed(3)}% pixels changed`);
      console.log(name,(difference*100).toFixed(3)+"%");
    }
    if(capture)await p.screenshot({path:`${folder}/${name}.png`,fullPage:name==="lab",animations:"disabled"});
    await p.close();
  }
  const p=await browser.newPage();
  const go=async route=>{await p.goto(origin+"#"+route);await p.locator("main h1").waitFor()};
  await go("home");await p.locator("#room-code").fill("ZZZZ1234");
  await p.locator("#join button").click();assert.equal(await p.locator("#room-code").getAttribute("aria-invalid"),"true");
  await go("catalog");await p.locator("[data-filter]").fill("Маф");assert.equal(await p.locator("#results .tile").count(),1);
  await p.locator("[data-status]").selectOption("Доступна");assert(await p.locator("#no-results").isVisible());
  await go("client-settings");await p.locator("#client-state").selectOption("absent");
  await go("client/counter");await p.getByRole("button",{name:"Установить",exact:true}).click();
  await p.getByRole("button",{name:"Создать лобби",exact:true}).click();
  await p.getByRole("button",{name:"Открыть управление",exact:true}).click();
  await p.getByRole("button",{name:"Закрыть демо-лобби",exact:true}).click();
  await p.locator("[data-library-search]").fill("none");assert(await p.locator("#no-library").isVisible());
  await go("client-settings");await p.locator("#client-state").selectOption("outdated");
  await go("client/counter");await p.getByRole("button",{name:"Обновить",exact:true}).click();
  await p.getByRole("button",{name:"Действия с игрой"}).click();assert(await p.locator("dialog").isVisible());
  await p.keyboard.press("Escape");assert.equal(await p.evaluate(()=>document.activeElement.getAttribute("aria-label")),"Действия с игрой");
  await go("lab");await p.getByRole("tab",{name:"Описание"}).focus();await p.keyboard.press("ArrowRight");
  assert.equal(await p.getByRole("tabpanel").innerText(),"Настольная игра с ведущим.");
  await p.getByRole("button",{name:"Боковая панель"}).click();assert(await p.locator("dialog.drawer").isVisible());await p.keyboard.press("Escape");
  await go("auth");await p.route("**/api/twitch/config",r=>r.fulfill({json:{enabled:false}}));
  await p.getByRole("button",{name:"Продолжить с Twitch"}).click();await p.waitForFunction(()=>document.querySelector("#auth-status")?.textContent.includes("недоступен"));
  for(const zoom of [1,1.25,1.5,2]){
    await p.setViewportSize({width:Math.floor(1280/zoom),height:Math.floor(720/zoom)});
    await go("client");assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  }
  await go("home");await p.setViewportSize({width:320,height:640});assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  if(capture)await writeFile(folder+"/checks.json",JSON.stringify(report,null,2)+"\n");
  assert.deepEqual(report.errors,[]);
  assert.deepEqual(report.screens.filter(s=>s.overflow||s.issues.length),[]);
  console.log(`${samples.length} viewport captures passed, axe WCAG A/AA, layout, keyboard, dialogs, filters, code validation and demo state transitions.`);
}finally{await browser.close()}
