// Private, disposable room made by measure.ps1. No room links or identities are printed.
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {chromium} from "playwright-core";
const links=JSON.parse(await readFile(process.env.SHOWBASE_BENCH_INVITES,"utf8"));
for(const role of ["local_owner","player"])assert.equal(new URL(links[role]).hostname,"127.0.0.1");
const browser=await chromium.launch({channel:"chrome"});
try{
  const owner=await browser.newPage(), player=await browser.newPage();
  for(const [p,role] of [[owner,"local_owner"],[player,"player"]]){
    await p.goto(links[role]);await p.getByLabel("Имя",{exact:true}).fill(role==="local_owner"?"Ведущий":"Игрок");
    await p.getByRole("button",{name:/Войти|Присоединиться/}).first().click();
  }
  await owner.getByRole("button",{name:/Начать раунд/}).click();
  for(let i=0;i<40;i++){
    await player.getByRole("button",{name:/Добавить очко|Добавить балл/}).click();
    await player.waitForTimeout(500);
  }
  await player.waitForFunction(()=>document.querySelector("#score")?.textContent==="40");
}finally{await browser.close()}
