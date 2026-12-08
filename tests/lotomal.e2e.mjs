import assert from "node:assert/strict";
import {fetchPackage} from "../apps/desktop/module-package.mjs";
import { createHash, randomBytes } from "node:crypto";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright-core";
import { stand } from "./stand.mjs";

test("release acquisition is pinned to the Host tag, digest and trusted asset host", async () => {
	const body = Buffer.from(JSON.stringify({format:1,manifest:{id:"lotomal",version:"0.1.1",sdkVersion:1,manifestVersion:1},files:{"ui.js":"test"}}));
	const game={id:"lotomal",version:"0.1.1",files:[{name:"ui.js"}],externalPackage:{
		filename:"lotomal-0.1.1.showbase",releaseTag:"v0.3.0",bytes:body.length,sha256:createHash("sha256").update(body).digest("hex")}};
	const requested=[];
	const fetchAsset=async(url,options)=>{
		requested.push(url);
		assert.equal(options.credentials,"omit");
		assert.equal(options.redirect,"manual");
		return requested.length===1 ? Response.redirect("https://release-assets.githubusercontent.com/fixture") : new Response(body);
	};
	assert.deepEqual(await fetchPackage(game,fetchAsset),{"ui.js":"test"});
	assert.equal(requested[0],"https://github.com/STREAMPROJECTS/showbase/releases/download/v0.3.0/lotomal-0.1.1.showbase");
	await assert.rejects(fetchPackage(game,async()=>Response.redirect("https://example.invalid/package")),/адрес/);
	await assert.rejects(fetchPackage(game,async()=>new Response(Buffer.alloc(body.length+1))),/Размер/);
	await assert.rejects(fetchPackage(game,async()=>new Response(Buffer.alloc(body.length))),/целостност/);
	await assert.rejects(fetchPackage(game,async()=>new Response("",{status:404})),/недоступен/);
	await assert.rejects(fetchPackage({...game,version:"1.0.0"},async()=>new Response(body)),/несовместим/);
});

for (const transport of ["protected", "direct-only"]) test(`Five Lotomal roles, moderated chat, manual barrel and restored mark (${transport})`, {timeout:90000}, async t => {
	const lab = await stand({SHOWBASE_GAME_ID:"lotomal", SHOWBASE_EXPERIMENTAL_LOTOMAL:"1", SHOWBASE_TRANSPORT:transport, SHOWBASE_ACCEPT_IP_EXPOSURE:transport==="direct-only"?"yes":""});
	t.after(()=>lab.close());
	const device = await lab.setup("lotomal");
	await lab.relay();
	const host = await lab.host(device);
	await host.ready("room_online");
	const browser = await chromium.launch({channel:"chrome"});
	t.after(()=>browser.close());
	const errors = [];
	async function enter(role) {
		const ctx = await browser.newContext({viewport:role==="player"?{width:390,height:844}:{width:1200,height:800}});
		const page = await ctx.newPage();
		page.on("pageerror", err => errors.push(err.message));
		await page.goto(host.links[role]);
		if (role !== "overlay") {
		await page.locator("#nick").fill(role);
		await page.getByRole("button",{name:"Войти",exact:true}).click();
		}
		await page.locator("#game h1").getByText("Lotomal").waitFor();
		return page;
	}
	const admin = await enter("admin"), player = await enter("player"),
		spectator = await enter("spectator"), overlay = await enter("overlay");
	const owner = await enter("owner");
	await admin.getByText("player · 0/15",{exact:true}).waitFor();
	await spectator.getByText("player · 0/15",{exact:true}).waitFor();
	// On a phone the table is split into ticket, leaders and chat sections, as in the original.
	await player.getByRole("button",{name:/^Чат/}).click();
	for(let i=1;i<=6;i++) {
		await player.getByRole("textbox",{name:"Сообщение"}).fill("message-"+i);
		await player.getByRole("button",{name:"Отправить"}).click();
		await spectator.getByText("player · message-"+i,{exact:true}).waitFor();
	}
	const revision=await spectator.locator("#revision").textContent();
	await spectator.getByRole("button",{name:"Предыдущие сообщения"}).click();
	await spectator.getByText("player · message-1",{exact:true}).waitFor();
	assert.equal(await spectator.locator("#revision").textContent(),revision);
	assert.equal(await player.getByText("player · message-1",{exact:true}).count(),0);
	for (const reader of [admin, player, spectator, overlay])
		assert.equal(await reader.getByRole("button",{name:"Удалить",exact:true}).count(),0);
	await owner.getByRole("button",{name:"Предыдущие сообщения"}).click();
	const oldest = owner.locator("#game p").filter({hasText:"player · message-1"});
	await oldest.getByRole("button",{name:"Удалить",exact:true}).click();
	await spectator.getByText("player · message-1",{exact:true}).waitFor({state:"detached"});
	await spectator.getByText("player · message-2",{exact:true}).waitFor();
	await spectator.getByRole("button",{name:"Последние сообщения"}).click();
	await spectator.getByText("player · message-6",{exact:true}).waitFor();
	owner.once("dialog", dialog => dialog.accept());
	await owner.getByRole("button",{name:"Очистить чат"}).click();
	await spectator.getByText("player · message-6",{exact:true}).waitFor({state:"detached"});
	await admin.getByRole("button",{name:"Начать раунд",exact:true}).click();
	await player.getByRole("button",{name:"Билет",exact:true}).click();
	const table = player.getByRole("table",{name:"Ваша карточка Lotomal"});
	await table.waitFor();
	const late = await lab.wire();
	late.send({
		v: 1, type: "join", room: host.code, role: "player", name: "Late player",
		proof: randomBytes(32).toString("hex"), resume: false,
		...(transport === "direct-only" ? {rtc: true} : {}),
	});
	const {m: grant} = await late.next();
	assert.equal(grant.type, "grant");
	late.send(grant);
	assert.deepEqual((await late.next()).m, {v: 1, type: "reject", code: "ROUND_STARTED"});
	if(transport==="direct-only") await player.locator("#transport").getByText(/Прямой WebRTC/).waitFor();
	const n = await table.getByRole("button").first().innerText();
	for (const page of [admin,overlay,spectator]) assert.equal(await page.locator("#game table").count(),0);
	if (process.env.SHOWBASE_CAPTURE === "1" && transport === "protected") {
		const folder="artifacts/screenshots/lotomal-local";
		await mkdir(folder,{recursive:true});
		for (const [name,page] of Object.entries({admin,player,spectator,overlay})) {
			await page.locator("#game").screenshot({path:folder+"/"+name+".png", mask:[page.locator("#game table")]});
		}
	}
	await admin.getByRole("spinbutton").fill(n);
	await admin.getByRole("button",{name:"Объявить номер"}).click();
	const cell=()=>player.getByRole("table").getByRole("button",{name:n,exact:true});
	await cell().click();
	await player.locator('table [aria-pressed="true"]').waitFor();
	await spectator.getByText("player · 1/15",{exact:true}).waitFor();
	await spectator.getByText("player · 1/15 · в сети",{exact:true}).waitFor();
	await player.goto("about:blank");
	await spectator.getByText("player · 1/15 · не в сети",{exact:true}).waitFor();
	await player.goto(host.links.player);
	await spectator.getByText("player · 1/15 · в сети",{exact:true}).waitFor();
	await player.locator('table [aria-pressed="true"]').waitFor();
	await spectator.getByText("Последний бочонок: "+n,{exact:true}).waitFor();
	await overlay.getByText("Последний бочонок: "+n,{exact:true}).waitFor();
	await admin.getByRole("button",{name:"Отменить выбранный номер"}).click();
	await player.waitForFunction(()=>document.querySelector("table") && !document.querySelector('table [aria-pressed="true"]'));
	await spectator.getByText("player · 0/15",{exact:true}).waitFor();
	assert.deepEqual(errors,[]);
});
