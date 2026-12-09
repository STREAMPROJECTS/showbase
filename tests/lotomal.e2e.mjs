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

// The organizer chooses: through the Showbase server, or directly to the organizer's computer over WebRTC.
for (const transport of ["protected", "direct-only", "prefer-direct"])
test(`Original Lotomal pages play a round through Showbase (${transport})`, {timeout:120000}, async t => {
	const lab = await stand({SHOWBASE_GAME_ID:"lotomal", SHOWBASE_TRANSPORT:transport,
		SHOWBASE_ACCEPT_IP_EXPOSURE: transport === "protected" ? "" : "yes"});
	t.after(()=>lab.close());
	const device = await lab.setup("lotomal");
	await lab.relay();
	const host = await lab.host(device);
	await host.ready("room_online");
	const browser = await chromium.launch({channel:"chrome"});
	t.after(()=>browser.close());
	const errors = [];
	const sockets = new Map();
	async function open(url, phone = false) {
		const ctx = await browser.newContext({viewport:phone?{width:390,height:844}:{width:1280,height:800}});
		const page = await ctx.newPage();
		page.on("pageerror", err => errors.push(err.message));
		sockets.set(page, []);
		page.on("websocket", ws => sockets.get(page).push(ws));
		await page.goto(url);
		return page;
	}
	// The organizer's own screen comes from this computer and lands in the room's ready lobby.
	const owner = await open(host.links.local_owner);
	await owner.getByRole("button",{name:"Начать игру"}).waitFor();
	// The screen shows the Showbase room code, the one «Войти по коду» on the site accepts.
	const room = new URL(host.links.local_owner).searchParams.get("room");
	assert.match(room, /^[A-F0-9]{8}$/);
	assert.equal((await owner.locator("#currentLobbyCode").innerText()).trim(), room);
	const code = await owner.evaluate(() => window.currentLobby.code);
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
	// In a direct room the player and the operator leave the Showbase server once their channel opens:
	// every frame of the round went between the browser and the organizer's computer.
	for (const page of [player, operator]) {
		const opened = sockets.get(page);
		assert.ok(opened.length >= 1);
		assert.equal(opened.every(ws => ws.isClosed()), transport !== "protected", "relay socket state for " + transport);
	}
	// Seats are separate: a player page never holds another seat's card or the operator's screens.
	const denied = await player.evaluate(async () => (await window.labFetch("/api/admin-state?lobbyId=x")).status);
	assert.equal(denied, 404);
	assert.deepEqual(errors,[]);
});
