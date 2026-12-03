import assert from "node:assert/strict";
import {readFile,writeFile} from "node:fs/promises";
import {createRequire} from "node:module";
import {chromium} from "playwright-core";
const require=createRequire(import.meta.url);
const b=await chromium.launch({channel:"chrome"});
const out="docs/design-review/compact";
try{
  const p=await b.newPage({viewport:{width:1280,height:720},reducedMotion:"reduce"});
  await p.goto("http://127.0.0.1:4376/states.html");
  await p.locator("#component option").first().waitFor({state:"attached"});
  await p.evaluate(await readFile(require.resolve("axe-core/axe.min.js"),"utf8"));
  const names=await p.locator("#component option").allTextContents();
  const report=[];
  for(const [i,name] of names.entries()){
    await p.selectOption("#component",String(i));
    for(const lang of ["ru","en"]){
      await p.selectOption("#language",lang);
      await p.setViewportSize(lang==="ru"?{width:1280,height:720}:{width:390,height:844});
      assert.equal(await p.locator(".specimen").count(),7);
      assert.equal(await p.locator(".specimen [inert]").count(),2);
      assert(await p.locator('[aria-busy="true"]').count()>0);
      assert(await p.locator('[data-kind="error"] .state-message').isVisible());
      assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),name+" overflow");
    }
    const issues=await p.evaluate(async()=>(await window.axe.run(document,{runOnly:["wcag2a","wcag2aa","wcag21a","wcag21aa","wcag22aa"]})).violations.map(r=>({rule:r.id,nodes:r.nodes.map(n=>n.target)})));
    report.push({name,states:7,languages:["ru","en"],issues});
  }
  if(process.argv.includes("--capture")){
    await p.selectOption("#language","ru");await p.selectOption("#component","0");
    await p.setViewportSize({width:1440,height:900});await p.locator("h1").click();
    await p.screenshot({path:out+"/component-states.png",fullPage:true});
    await writeFile(out+"/component-states.json",JSON.stringify(report,null,2)+"\n");
  }
  assert.deepEqual(report.filter(r=>r.issues.length),[]);
  console.log(`${names.length} components, ${names.length*14} state/language combinations, no horizontal overflow or automated WCAG findings.`);
}finally{await b.close()}
