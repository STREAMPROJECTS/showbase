// What a player who plays through the server costs: messages the server receives for a way in, a barrel and a mark in
// Lotomal, counted by the local relay, and what that means for the free daily quota of Cloudflare.
//   pnpm build && node scripts/relay-cost.mjs [players]
// Measured: messages. Calculated: everything per hour and per day, with the rates printed next to it.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { sleep, stand } from "../tests/stand.mjs";

const players = Number(process.argv[2] ?? 8), barrels = 8;
// Durable Objects, Workers Free: 100,000 requests a day, 20 incoming WebSocket messages count as one request.
// https://developers.cloudflare.com/durable-objects/platform/pricing/ (read on 2026-12-19)
const quota = { requestsPerDay: 100000, messagesPerRequest: 20 };
const lab = await stand({ SHOWBASE_GAME_ID: "lotomal", SHOWBASE_TRANSPORT: "prefer-direct", SHOWBASE_ACCEPT_IP_EXPOSURE: "yes" });
const browser = await chromium.launch({ channel: process.env.SHOWBASE_BROWSER ?? "chrome" });
try {
	const device = await lab.setup("cost");
	const relay = await lab.relay();
	const host = await lab.host(device);
	await host.ready("room_online");
	const open = async (url, direct) => {
		const context = await browser.newContext();
		if (!direct) await context.addInitScript(() => { delete window.RTCPeerConnection; });
		const page = await context.newPage();
		await page.goto(url);
		return page;
	};
	const owner = await open(host.links.local_owner, true);
	const operator = await open(host.links.admin, true);
	await operator.getByText("Панель ведущего").waitFor();
	await sleep(2000);
	let idle = { messages: 0, bytes: 0 };
	const spent = async (act) => {
		const before = await relay.stats(), started = performance.now();
		await act();
		await sleep(700);
		const after = await relay.stats(), seconds = (performance.now() - started) / 1000;
		// Pages ping the local relay every five seconds; the public one answers them by itself.
		return {
			messages: Math.max(0, after.inFrames - before.inFrames - idle.messages * seconds),
			bytes: Math.max(0, after.outBytes - before.outBytes - idle.bytes * seconds),
		};
	};
	const guests = [];
	const entry = await spent(async () => {
		for (let i = 0; i < players; i++) {
			guests.push(await open(host.links.player, false));
			await guests[i].getByText("Ждём начала игры").waitFor();
		}
	});
	const quiet = await spent(() => sleep(14300));
	idle = { messages: quiet.messages / 15, bytes: quiet.bytes / 15 };
	const start = await spent(async () => {
		await owner.getByRole("button", { name: "Начать игру" }).click();
		for (const page of guests) await page.getByText("0 / 90").waitFor();
	});
	const numbers = await guests[0].locator(".cell[data-number]").evaluateAll((cells) => cells.map((cell) => Number(cell.dataset.number)));
	const drawn = { messages: 0, bytes: 0 }, marks = { messages: 0, bytes: 0 };
	const add = (sum, part) => { for (const key of Object.keys(sum)) sum[key] += part[key]; };
	for (const [i, number] of numbers.slice(0, barrels).entries()) {
		add(drawn, await spent(async () => {
			await operator.getByRole("button", { name: String(number), exact: true }).click();
			for (const page of guests) await page.locator("#gameDrawnList").getByText(String(number), { exact: true }).first().waitFor();
		}));
		add(marks, await spent(async () => {
			await guests[0].locator(`.cell[data-number="${number}"]`).click();
			await guests[0].getByText(`${i + 1} / 90`).waitFor();
		}));
	}
	const row = (what, { messages, bytes }, n) => ({ what, "messages to the server": Math.round(messages), "per unit": Math.round((messages / n) * 10) / 10, "KB to browsers": Math.round(bytes / 1024) });
	console.table([row(`${players} ways in`, entry, players), row("a round starts", start, 1), row(`${barrels} barrels to ${players} players`, drawn, barrels), row(`${barrels} marks of one player`, marks, barrels)]);
	// The public server answers the keep-alive word itself; a real ping goes through twice a minute (page and Host).
	const perPlayerHour = (2 * 2 * 60 + 6 * 15 * (marks.messages / barrels) + entry.messages / players) / quota.messagesPerRequest + 2;
	const perRoomHour = 3600 / 30 + (6 * 90 * (drawn.messages / barrels)) / quota.messagesPerRequest;
	console.log(JSON.stringify({ assumed: "6 rounds an hour, 90 barrels and 15 marks of a player in a round", requestsPerPlayerHour: Math.round(perPlayerHour), requestsPerRoomHour: Math.round(perRoomHour), freePlayerHoursPerDay: Math.round((quota.requestsPerDay * 0.7) / perPlayerHour), freeRoomHoursPerDay: Math.round((quota.requestsPerDay * 0.3) / perRoomHour) }));
	assert.ok(drawn.messages / barrels < players + 6, "A barrel must not cost a message per player");
} finally {
	await browser.close();
	await lab.close();
}
