import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { chromium } from "playwright-core";
import { stand } from "./stand.mjs";
import { lobbyAnswers, siteAnswers } from "../apps/desktop/way-in.mjs";

async function session(t, policy) {
	const s = await stand({
		SHOWBASE_TRANSPORT: policy,
		SHOWBASE_ACCEPT_IP_EXPOSURE: "yes",
	});
	t.after(() => s.close());
	const dev = await s.setup("rtc"),
		relay = await s.relay(),
		h = await s.host(dev);
	await h.ready("room_online");
	const b = await chromium.launch({
		channel: process.env.SHOWBASE_BROWSER ?? "chrome",
	});
	t.after(() => b.close());
	async function page(role, block = false, roomHost = h) {
		const ctx = await b.newContext();
		if (block === true)
			await ctx.addInitScript(() => {
				window.RTCPeerConnection = class {
					constructor() {
						throw Error("ICE unavailable");
					}
				};
			});
		if (block === "slow")
			await ctx.addInitScript(() => {
				const { setRemoteDescription } = RTCPeerConnection.prototype;
				RTCPeerConnection.prototype.setRemoteDescription = async function (description) {
					window.closeDirect = () => window.channel.close();
					this.addEventListener("datachannel", ({ channel }) => { window.channel = channel; });
					await new Promise((go) => { window.openDirect = go; });
					return setRemoteDescription.call(this, description);
				};
			});
		if (block === "lose-ack")
			await ctx.addInitScript(() => {
				const Native = window.RTCPeerConnection;
				window.RTCPeerConnection = class extends Native {
					constructor(...args) {
						super(...args);
						this.addEventListener("datachannel", ({ channel }) => {
							channel.addEventListener("message", (event) => {
								const frame = JSON.parse(event.data);
								if (
									frame.type === "ack" &&
									frame.id === sessionStorage.getItem("lost-ack")
								)
									sessionStorage.setItem("replayed-ack", frame.id);
								if (
									frame.type === "ack" &&
									!sessionStorage.getItem("lost-ack")
								) {
									event.stopImmediatePropagation();
									sessionStorage.setItem("lost-ack", frame.id);
									channel.close();
								}
							});
						});
					}
				};
			});
		const p = await ctx.newPage(),
			types = [],
			frames = [];
		p.on("websocket", (ws) => {
			for (const ev of ["framesent", "framereceived"])
				ws.on(ev, (f) => {
					if (String(f.payload).startsWith("showbase:")) return;
					const frame = JSON.parse(f.payload);
					types.push(frame.type);
					frames.push({ type: frame.type, id: frame.id, direction: ev });
				});
		});
		await p.goto(roomHost.links[role]);
		await p.getByLabel("Имя", { exact: true }).fill(role);
		await p.getByRole("button", { name: "Войти" }).click();
		return { p, types, frames };
	}
	return { page, h, relay, s, dev };
}
test("browser and native host play over RTC, delta delivery and session recovery", {
	timeout: 50000,
}, async (t) => {
	const { page, h, relay } = await session(t, "direct-only");
	const owner = await page("local_owner"),
		{ p, types } = await page("player");
	await p.waitForFunction(
		() =>
			document
				.querySelector("#transport")
				.textContent.includes("Прямой WebRTC"),
		null,
		{ timeout: 16000 },
	);
	const privateValue = await p.locator("#personal").innerText();
	await owner.p.getByRole("button", { name: "Начать раунд" }).click();
	const until = Date.now() + 4000;
	while ((await relay.stats()).sockets !== 1 && Date.now() < until)
		await new Promise((r) => setTimeout(r, 25));
	const before = await relay.stats();
	assert.equal(before.sockets, 1, "only the Host uplink remains");
	await p.getByRole("button", { name: "Добавить очко" }).click();
	await p.waitForFunction(
		() => document.querySelector("#score").textContent === "1",
	);
	const after = await relay.stats();
	assert.equal(after.outFrames, before.outFrames);
	assert.equal(after.inFrames, before.inFrames);
	assert.ok(
		!types.includes("command") &&
			!types.includes("ack") &&
			!types.includes("snapshot") &&
			!types.includes("delta"),
	);
	assert.equal((await h.stats()).rtc.ready, 1);
	await p.reload();
	await p.waitForFunction(
		() => document.querySelector("#score")?.textContent === "1",
	);
	assert.equal(await p.locator("#personal").innerText(), privateValue);
	const blocked = await page("player", true);
	await blocked.p.getByText(/Не получилось подключиться к компьютеру ведущего/).waitFor();
	assert.ok(!blocked.types.includes("snapshot"));
});
test("direct rooms stay isolated when one host is revoked; invalid owner gets no SDP", {
	timeout: 40000,
}, async (t) => {
	const { page, h, s, dev } = await session(t, "direct-only");
	const impostor = await s.wire();
	impostor.send({
		v: 1,
		type: "join",
		room: h.code,
		role: "owner",
		proof: "1".repeat(64),
		resume: false,
		name: "Invalid",
		rtc: true,
	});
	const grant = (await impostor.next()).m;
	assert.equal(grant.type, "grant");
	impostor.send(grant);
	assert.equal((await impostor.next()).m.code, "FORBIDDEN");
	const other = await s.host(await s.setup("other-host"));
	await other.ready("room_online");
	const a = await page("player"),
		b = await page("player", false, other),
		owner = await page("local_owner", false, other);
	for (const { p } of [a, b])
		await p.waitForFunction(() =>
			document
				.querySelector("#transport")
				.textContent.includes("Прямой WebRTC"),
		);
	assert.notEqual(
		await a.p.locator("#personal").innerText(),
		await b.p.locator("#personal").innerText(),
	);
	await owner.p.getByRole("button", { name: "Начать раунд" }).click();
	await b.p.getByRole("button", { name: "Добавить очко" }).click();
	await b.p.waitForFunction(
		() => document.querySelector("#score").textContent === "1",
	);
	assert.equal(await a.p.locator("#score").innerText(), "0");
	assert.equal(
		await s.run("scripts/manage-device.mjs", s.base, ["revoke", dev.id]).done,
		0,
	);
	await h.ready("registration_rejected");
	assert.equal((await h.stats()).rtc.ready, 0);
	await b.p.getByRole("button", { name: "Добавить очко" }).click();
	await b.p.waitForFunction(
		() => document.querySelector("#score").textContent === "2",
	);
});
for (const mode of ["direct-only", "prefer-direct"])
	test(`committed RTC command with missing ACK recovers in ${mode}`, {
		timeout: 40000,
	}, async (t) => {
		const { page } = await session(t, mode);
		const owner = await page("local_owner"),
			{ p, frames } = await page("player", "lose-ack");
		await p.waitForFunction(() =>
			document
				.querySelector("#transport")
				.textContent.includes("Прямой WebRTC"),
		);
		const secret = await p.locator("#personal").innerText();
		await owner.p.getByRole("button", { name: "Начать раунд" }).click();
		await p.getByRole("button", { name: "Добавить очко" }).click();
		await p.waitForFunction(
			(mode) =>
				sessionStorage.getItem("lost-ack") &&
				(mode !== "direct-only" || sessionStorage.getItem("replayed-ack")) &&
				document.querySelector("#transport").textContent.includes("Прямой WebRTC") &&
				document.querySelector("#status").textContent === "На связи" &&
				document.querySelector("#score").textContent === "1",
			mode,
		);
		const lost = await p.evaluate(() => sessionStorage.getItem("lost-ack"));
		if (mode === "direct-only")
			assert.ok(
				!frames.some(
					(f) =>
						f.type === "command" || f.type === "snapshot" || f.type === "ack",
				),
			);
		else {
			assert.ok(
				frames.some(
					(f) =>
						f.direction === "framesent" &&
						f.type === "command" &&
						f.id === lost,
				),
			);
			assert.ok(
				frames.some(
					(f) =>
						f.direction === "framereceived" &&
						f.type === "ack" &&
						f.id === lost,
				),
			);
		}
		assert.equal(await p.locator("#personal").innerText(), secret);
		await p.getByRole("button", { name: "Добавить очко" }).click();
		await owner.p.waitForFunction(
			() => document.querySelector("#score").textContent === "2",
		);
	});
test("a player plays through the server at once and moves to a direct channel in the middle of the presses", { timeout: 40000 }, async (t) => {
	const { page, h, relay, s } = await session(t, "prefer-direct");
	const owner = await page("local_owner");
	await owner.p.getByRole("button", { name: "Начать раунд" }).click();
	const { p, frames } = await page("player", "slow");
	const add = p.getByRole("button", { name: "Добавить очко" });
	await add.waitFor();
	assert.match(await p.locator("#transport").textContent(), /WebSocket/);
	const seat = await p.locator("#personal").innerText();
	let points = 0;
	const press = async () => {
		await add.click();
		points++;
		await p.waitForFunction((n) => document.querySelector("#score").textContent === String(n), points);
	};
	await press();
	assert.ok(frames.some((f) => f.direction === "framesent" && f.type === "command"), "The first press goes through the server");
	await p.evaluate(() => window.openDirect());
	while (!(await p.locator("#transport").textContent()).includes("Прямой WebRTC")) await press();
	await press();
	await owner.p.waitForFunction((n) => document.querySelector("#score").textContent === String(n), points);
	for (const end = Date.now() + 4000; (await relay.stats()).sockets !== 1; await new Promise((r) => setTimeout(r, 25)))
		assert.ok(Date.now() < end, "The server's line must be free after the move");
	assert.equal((await h.stats()).rtc.ready, 1);
	assert.match(await p.locator("#transport").textContent(), /Переподключения 0/);
	// The direct channel dies: the server carries the game again, and the seat is the same.
	await p.evaluate(() => window.closeDirect());
	await p.locator("#transport").filter({ hasText: "Переподключения 1" }).waitFor({ state: "attached" });
	await press();
	assert.equal(await p.locator("#personal").innerText(), seat);
	// The server goes away in the middle of a move: the page comes back with it and counts every press once.
	await p.evaluate(() => window.openDirect());
	await relay.stop();
	await s.relay();
	await p.locator("body.online").waitFor({ timeout: 15000 });
	await press();
	await owner.p.waitForFunction((n) => document.querySelector("#score").textContent === String(n), points);
});
test("a direct way that keeps breaking is left alone, and a restart of the organizer's program is not blamed on it", { timeout: 60000 }, async (t) => {
	const { page, h, s, dev } = await session(t, "prefer-direct");
	const { p } = await page("player", "slow");
	const line = (text) => p.locator("#transport").filter({ hasText: text }).waitFor({ state: "attached", timeout: 15000 });
	const breaks = async (n) => {
		await p.evaluate(() => window.openDirect());
		await line("Прямой WebRTC");
		await p.evaluate(() => window.closeDirect());
		await line(`Переподключения ${n}`);
		await p.locator("body.online").waitFor();
	};
	await p.locator("body.online").waitFor();
	await breaks(1);
	await breaks(2);
	// After two short lives this tab stays on the server: no offer comes any more.
	await p.evaluate(() => { window.openDirect = undefined; });
	await p.waitForTimeout(2500);
	assert.equal(await p.evaluate(() => window.openDirect), undefined);
	assert.match(await p.locator("#transport").textContent(), /WebSocket/);
	assert.equal((await h.stats()).rtc.ready, 0);
	// The page cannot tell a bad way from a restart, so the new process starts with a clean sheet and tries again.
	await h.stop();
	const again = await s.host(dev);
	await again.ready("room_online");
	await p.waitForFunction(() => window.openDirect, undefined, { timeout: 20000 });
	await p.evaluate(() => window.openDirect());
	await line("Прямой WebRTC");
});
test("negotiation failure falls back only in prefer-direct", {
	timeout: 30000,
}, async (t) => {
	const { page } = await session(t, "prefer-direct");
	const { p, types } = await page("player", true);
	await p.waitForFunction(
		() => document.querySelector("#status").textContent === "На связи",
	);
	// The player is in through the server at once; the offer of a direct channel may come a moment later.
	assert.ok(types.includes("snapshot"));
	for (const end = Date.now() + 8000; !types.includes("rtc-offer"); await new Promise((r) => setTimeout(r, 25)))
		assert.ok(Date.now() < end, "The Host must still look for a direct channel");
	assert.equal(await p.locator("#status").textContent(), "На связи");
});
test("a direct game goes on while the site is away; a revoked device still loses everybody", { timeout: 40000 }, async (t) => {
	const { page, h, relay, s, dev } = await session(t, "direct-only");
	const owner = await page("local_owner"), { p } = await page("player");
	await p.locator("#transport").filter({ hasText: "Прямой WebRTC" }).waitFor({ state: "attached" });
	await owner.p.getByRole("button", { name: "Начать раунд" }).click();
	const score = async (points) => {
		await p.getByRole("button", { name: "Добавить очко" }).click();
		await p.locator("#score").getByText(String(points), { exact: true }).waitFor();
	};
	await score(1);
	const until = Date.now() + 4000;
	while ((await relay.stats()).sockets !== 1 && Date.now() < until) await new Promise((r) => setTimeout(r, 25));
	const seat = await p.locator("#personal").innerText();
	await relay.stop();
	await h.ready("room_offline");
	await score(2);
	assert.equal((await h.stats()).rtc.ready, 1);
	assert.match(await p.locator("#transport").textContent(), /Переподключения 0/);
	const online = h.events.filter((e) => e.event === "room_online").length;
	await s.relay();
	for (const end = Date.now() + 9000; h.events.filter((e) => e.event === "room_online").length === online; await new Promise((r) => setTimeout(r, 50)))
		assert.ok(Date.now() < end, "The Host must come back to the site");
	await score(3);
	assert.equal(await p.locator("#personal").innerText(), seat);
	assert.equal(await s.run("scripts/manage-device.mjs", s.base, ["revoke", dev.id]).done, 0);
	await h.ready("registration_rejected");
	assert.equal((await h.stats()).rtc.ready, 0);
});
test("the readiness check walks the player's way in and takes no seat", { timeout: 20000 }, async (t) => {
	const { h, relay, s } = await session(t, "direct-only");
	const { SHOWBASE_WEB_ORIGIN: site, SHOWBASE_RELAY_ORIGIN: door } = s.base;
	assert.deepEqual(await Promise.all([siteAnswers(`${site}/`), lobbyAnswers(door, site, h.code), lobbyAnswers(door, site, "00000000")]), ["ok", "ok", "missing"]);
	const answer = once(h.child, "message", { signal: AbortSignal.timeout(15000) });
	h.child.send("roster");
	const [roster] = await answer;
	assert.deepEqual([roster.guests, roster.waiting], [[], []]);
	await relay.stop();
	assert.deepEqual(await Promise.all([siteAnswers(`${site}/`), lobbyAnswers(door, site, h.code)]), ["down", "missing"]);
});
