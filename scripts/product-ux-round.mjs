// Exercise role-specific URLs issued by the installed Host in its disposable profile.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";

const links = JSON.parse(await readFile(process.env.SHOWBASE_BENCH_INVITES, "utf8"));
for (const role of ["local_owner", "player", "local_overlay"])
 assert.equal(new URL(links[role]).hostname, "127.0.0.1");

const browser = await chromium.launch({channel:"chrome"});
try {
 const owner = await browser.newPage();
 const guest = await browser.newPage();
 for (const [page, role, name] of [[owner,"local_owner","Ведущий"], [guest,"player","Игрок"]]) {
  await page.goto(links[role]);
  await page.getByLabel("Имя",{exact:true}).fill(name);
  await page.getByRole("button",{name:/Войти|Присоединиться/}).first().click();
 }
 await owner.getByRole("button",{name:"Начать раунд"}).click();
 for (let score=1; score<=40; score++) {
  await guest.getByRole("button",{name:/Добавить очко|Добавить балл/}).click();
  await guest.waitForFunction(n => document.querySelector("#score")?.textContent === String(n), score);
  await new Promise(resolve=>setTimeout(resolve,500));
 }
 await owner.waitForFunction(()=>document.querySelector("#score")?.textContent === "40");
 const overlay = await browser.newPage();
 await overlay.goto(links.local_overlay);
 await overlay.locator("body.overlay.online").waitFor();
 assert.equal(await overlay.locator("button:visible, header:visible, #personal").count(),0);
 await overlay.waitForFunction(()=>document.querySelector("#score")?.textContent === "40");
 for (const [page,role] of [[owner,"owner"],[overlay,"obs"]])
  await page.locator("#game").screenshot({path:join(process.env.SHOWBASE_UX_OUTPUT, `round-${role}.png`)});
} finally {
 await browser.close();
}
