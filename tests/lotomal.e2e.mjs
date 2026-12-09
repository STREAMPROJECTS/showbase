import assert from "node:assert/strict";
import {fetchPackage} from "../apps/desktop/module-package.mjs";
import { createHash } from "node:crypto";
import test from "node:test";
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

// Host runs Lotomal rooms over the protected relay only (supervisor.mjs); the pages have no WebRTC path.
test("Original Lotomal pages play a round through Showbase", {timeout:120000}, async t => {
	const lab = await stand({SHOWBASE_GAME_ID:"lotomal", SHOWBASE_TRANSPORT:"protected"});
	t.after(()=>lab.close());
	const device = await lab.setup("lotomal");
	await lab.relay();
	const host = await lab.host(device);
	await host.ready("room_online");
	const browser = await chromium.launch({channel:"chrome"});
	t.after(()=>browser.close());
	const errors = [];
	async function open(url, phone = false) {
		const ctx = await browser.newContext({viewport:phone?{width:390,height:844}:{width:1280,height:800}});
		const page = await ctx.newPage();
		page.on("pageerror", err => errors.push(err.message));
		await page.goto(url);
		return page;
	}
	// The organizer's own screen comes from this computer and lands in the room's ready lobby.
	const owner = await open(host.links.local_owner);
	await owner.getByRole("button",{name:"Начать игру"}).waitFor();
	const code = (await owner.locator("#currentLobbyCode").innerText()).trim();
	assert.match(code, /^[A-Z0-9]{6}$/);
	// One player link for everyone. A site without profile statistics never asks the player to sign in.
	const player = await open(host.links.player, true);
	await player.getByText("Ждём начала игры").waitFor();
	assert.equal(await player.locator(".sb-gate").count(), 0);
	assert.ok(new URL(player.url()).searchParams.get("join") === code);
	await owner.getByText("2 / 1000").waitFor();
	// The operator panel and the OBS scene find the lobby on their own.
	const operator = await open(host.links.admin);
	await operator.getByText("Панель ведущего").waitFor();
	await operator.waitForURL(/lobbyId=lobby-/);
	const overlay = await open(host.links.local_overlay);
	await overlay.waitForURL(/lobbyId=lobby-/);
	await owner.getByRole("button",{name:"Начать игру"}).click();
	await player.getByText("Мой билет").waitFor();
	const numbers = await player.locator(".cell[data-number]").evaluateAll(cells => cells.map(c => Number(c.dataset.number)));
	assert.equal(numbers.length, 15);
	for (const number of numbers) {
		await operator.getByRole("button",{name:String(number),exact:true}).click();
		await player.locator(`#gameDrawnList`).getByText(String(number),{exact:true}).first().waitFor();
		await player.locator(`.cell[data-number="${number}"]`).click();
	}
	await player.locator("#winModal.show").waitFor();
	await overlay.getByText(String(numbers.at(-1)),{exact:true}).first().waitFor();
	const finished = await host.ready("round_finished");
	assert.equal(finished.drawn, 15);
	assert.equal(finished.players.filter(p => p.won).length, 1);
	assert.equal(finished.players.filter(p => p.ticket).length, 0);
	// Seats are separate: a player page never holds another seat's card or the operator's screens.
	const denied = await player.evaluate(async () => (await window.labFetch("/api/admin-state?lobbyId=x")).status);
	assert.equal(denied, 404);
	assert.deepEqual(errors,[]);
});
