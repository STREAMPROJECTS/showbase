// A network that lets nobody through directly: the server carries the game and the player notices nothing. In a room
// without the server a newcomer gets advice and one more try, somebody who already plays is connected again by itself.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { after, before, describe } from "node:test";
import { chromium } from "playwright-core";
import { atOnce, browserArgs } from "./cloudflare.mjs";
import { sleep, stand } from "./stand.mjs";

let browser;
before(async () => {
	browser = await chromium.launch({ channel: process.env.SHOWBASE_BROWSER ?? "chrome", args: browserArgs });
});
after(() => browser.close());

// The closed network: the answer reaches the organizer, but holds no address to connect to.
function closedNetwork() {
	const { setLocalDescription } = RTCPeerConnection.prototype;
	const local = Object.getOwnPropertyDescriptor(RTCPeerConnection.prototype, "localDescription");
	RTCPeerConnection.prototype.setLocalDescription = function (...args) {
		return setLocalDescription.apply(this, args);
	};
	Object.defineProperty(RTCPeerConnection.prototype, "localDescription", {
		get() {
			const description = local.get.call(this);
			if (!description || localStorage.getItem("open") === "yes") return description;
			const sdp = description.sdp.replace(/^a=candidate.*\r\n/gm, "").replace(/^a=ice-pwd:.*/m, `a=ice-pwd:${"x".repeat(24)}`);
			return { type: description.type, sdp };
		},
	});
}

describe("a closed network and the server", { concurrency: atOnce(3) }, () => {
	for (const [id, inside] of [["lotomal", "Ждём начала игры"], ["quiz-board", "Ведущий ещё выбирает пак"], ["wheel-show", "Ведущий готовит раунд."], ["poker-table", "За стол сажает ведущий."]])
		test(id, { timeout: 60000 }, async (t) => {
			const lab = await stand({ SHOWBASE_GAME_ID: id, SHOWBASE_TRANSPORT: "prefer-direct", SHOWBASE_ACCEPT_IP_EXPOSURE: "yes" });
			t.after(() => lab.close());
			const device = await lab.setup("closed");
			await lab.relay();
			const host = await lab.host(device);
			await host.ready("room_online");
			const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
			t.after(() => context.close());
			await context.addInitScript(closedNetwork);
			const page = await context.newPage();
			const started = performance.now();
			await page.goto(host.links.player);
			await page.getByText(inside).first().waitFor({ timeout: 5000 });
			t.diagnostic(`in after ${Math.round(performance.now() - started)} ms`);
			// The search for a direct channel gives up after twelve seconds; nothing on the page may change then.
			await page.evaluate(() => {
				window.said = [];
				new MutationObserver(() => window.said.push(document.body.innerText)).observe(document.body, { childList: true, subtree: true, characterData: true });
			});
			await sleep(14000);
			const said = (await page.evaluate(() => window.said)).join("\n");
			assert.ok(!/прервалась|Не получилось|Пробуем/.test(said), said.slice(0, 300));
			const answer = once(host.child, "message", { signal: AbortSignal.timeout(15000) });
			host.child.send("roster");
			const [{ guests, waiting }] = await answer;
			assert.deepEqual([guests.length, guests[0].path, guests[0].drops, waiting], [1, "relay", 0, []]);
		});
});

// The network is gone, and nothing tells the browser: bytes just stop, as in a lift. A browser without WebRTC plays
// only through the server, so the page has to notice this by itself.
describe("the server's path goes silent", { concurrency: atOnce(4) }, () => {
	for (const [id, inside] of [["showbase.test-game", ""], ["lotomal", "Ждём начала игры"], ["quiz-board", "Ведущий ещё выбирает пак"], ["wheel-show", "Ведущий готовит раунд."], ["poker-table", "За стол сажает ведущий."]])
		test(id, { timeout: 70000 }, async (t) => {
			const lab = await stand({ SHOWBASE_GAME_ID: id, SHOWBASE_TRANSPORT: "prefer-direct", SHOWBASE_ACCEPT_IP_EXPOSURE: "yes" });
			t.after(() => lab.close());
			const device = await lab.setup("silence");
			await lab.relay();
			const host = await lab.host(device);
			await host.ready("room_online");
			const context = await browser.newContext();
			t.after(() => context.close());
			await context.addInitScript(() => { delete window.RTCPeerConnection; });
			const page = await context.newPage();
			let silent = false;
			await page.routeWebSocket(/\/room/, (ws) => {
				const server = ws.connectToServer();
				const dead = () => silent || ws.lost;
				ws.onMessage((m) => { if (dead()) ws.lost = true; else server.send(m); });
				server.onMessage((m) => { if (dead()) ws.lost = true; else ws.send(m); });
				// The word about closing does not come through either.
				ws.onClose(() => {});
				server.onClose((code, reason) => { if (!dead()) void ws.close({ code, reason }); });
			});
			await page.goto(host.links.player);
			if (!inside) {
				await page.getByLabel("Имя", { exact: true }).fill("Игрок");
				await page.getByRole("button", { name: "Войти" }).click();
			}
			const there = inside ? page.getByText(inside).first() : page.locator("body.online");
			await there.waitFor();
			const word = page.getByText(/Связь с ведущим прервалась|Переподключаемся/).first();
			silent = true;
			const started = performance.now();
			await (inside ? word.waitFor({ timeout: 25000 }) : page.locator("body:not(.online)").waitFor({ timeout: 25000 }));
			t.diagnostic(`noticed after ${Math.round(performance.now() - started)} ms`);
			silent = false;
			const back = performance.now();
			const returned = async () => {
				await (inside ? word.waitFor({ state: "hidden", timeout: 20000 }) : there.waitFor({ timeout: 20000 }));
				await there.waitFor();
			};
			await returned();
			t.diagnostic(`back after ${Math.round(performance.now() - back)} ms`);

			// A phone left the Wi-Fi for the mobile network: the line is dead, and the browser says so.
			await sleep(500);
			silent = true;
			await page.evaluate(() => new Promise((sent) => setTimeout(sent, 300)));
			const changed = performance.now();
			await page.evaluate(() => dispatchEvent(new Event("online")));
			await (inside ? word.waitFor({ timeout: 6000 }) : page.locator("body:not(.online)").waitFor({ timeout: 6000 }));
			silent = false;
			await page.evaluate(() => dispatchEvent(new Event("online")));
			await returned();
			t.diagnostic(`another network after ${Math.round(performance.now() - changed)} ms`);
		});
});

// The organizer's program is away while the server goes on answering: the network of the player is in order, and the
// page must not begin to spare its line.
describe("only the organizer goes silent", { concurrency: atOnce(3) }, () => {
	for (const [id, inside] of [["showbase.test-game", ""], ["lotomal", "Ждём начала игры"], ["wheel-show", "Ведущий готовит раунд."], ["poker-table", "За стол сажает ведущий."]])
		test(id, { timeout: 150000 }, async (t) => {
			const lab = await stand({ SHOWBASE_GAME_ID: id, SHOWBASE_TRANSPORT: "prefer-direct", SHOWBASE_ACCEPT_IP_EXPOSURE: "yes" });
			t.after(() => lab.close());
			const device = await lab.setup("away");
			await lab.relay();
			const host = await lab.host(device);
			await host.ready("room_online");
			const context = await browser.newContext();
			t.after(() => context.close());
			await context.addInitScript(() => { delete window.RTCPeerConnection; });
			const page = await context.newPage();
			let away = false, answers = 0, lines = 0;
			// What went over the lines and when: a page that blames its network has to have a reason.
			const log = [], began = performance.now();
			const note = (line, what) => log.push(`${Math.round(performance.now() - began)} ${line}${what}`);
			await page.routeWebSocket(/\/room/, (ws) => {
				const line = ++lines;
				note(line, " open");
				const server = ws.connectToServer();
				const kind = (m) => (String(m).startsWith("showbase:") ? String(m).slice(9) : JSON.parse(m).type);
				ws.onMessage((m) => {
					note(line, `>${kind(m)}`);
					server.send(m);
				});
				ws.onClose((code, reason) => {
					note(line, " closed");
					void server.close({ code, reason });
				});
				server.onMessage((m) => {
					note(line, `<${kind(m)}`);
					if (m === "showbase:alive") answers++;
					if (!away || m === "showbase:alive" || JSON.parse(m).type === "grant") ws.send(m);
				});
			});
			await page.goto(host.links.player);
			if (!inside) {
				await page.getByLabel("Имя", { exact: true }).fill("Игрок");
				await page.getByRole("button", { name: "Войти" }).click();
			}
			const there = inside ? page.getByText(inside).first() : page.locator("body.online");
			await there.waitFor();
			away = true;
			const before = lines;
			// The page in the game notices first, and then one that is only entering.
			for (const until = Date.now() + 100000; lines < before + 2; await sleep(200)) assert.ok(Date.now() < until, `${lines - before} new lines`);
			assert.ok(answers > 2);
			assert.ok(!Number(await page.evaluate(() => sessionStorage.getItem("showbase/short-lines"))), `The page blames its own network: ${log.slice(-60).join(" | ")}`);
			away = false;
			await there.waitFor({ timeout: 20000 });
		});
});

// Some providers let a connection to a foreign server carry a few kilobytes, and then both directions go silent while
// the connection stays. The program and the pages take short lines there and change them in time.
describe("a provider freezes the line to the server", { concurrency: atOnce(3) }, () => {
	// The organizer sits behind such a provider: the program notices it, and the guests do not.
	test("the organizer's own line", { timeout: 360000 }, async (t) => {
		const lab = await stand({ SHOWBASE_GAME_ID: "showbase.test-game", SHOWBASE_TRANSPORT: "prefer-direct", SHOWBASE_ACCEPT_IP_EXPOSURE: "yes" });
		t.after(() => lab.close());
		const device = await lab.setup("provider");
		await lab.relay();
		const sockets = new Set();
		let lines = 0;
		let limit = 7;
		const provider = createServer((client) => {
			lines++;
			const server = connect(lab.door(), "127.0.0.1");
			let got = 0;
			server.on("data", (data) => { if (++got <= limit) client.write(data); });
			// The relay answers only to its own address.
			client.on("data", (data) => {
				if (got <= limit) server.write(got ? data : Buffer.from(data.toString("latin1").replace(/^Host: .*$/im, `Host: 127.0.0.1:${lab.base.SHOWBASE_PORT}`), "latin1"));
			});
			for (const socket of [client, server]) {
				sockets.add(socket);
				socket.on("error", () => {});
			}
			client.on("close", () => server.destroy());
			server.on("close", () => { if (got <= limit) client.destroy(); });
		});
		provider.listen(0, "127.0.0.1");
		await once(provider, "listening");
		t.after(() => {
			provider.close();
			for (const socket of sockets) socket.destroy();
		});
		device.env.SHOWBASE_RELAY_ORIGIN = await lab.through(provider.address().port);
		const host = await lab.host(device);
		const roster = async () => {
			const answer = once(host.child, "message", { signal: AbortSignal.timeout(15000) });
			host.child.send("roster");
			return (await answer)[0];
		};
		const enter = async (name, closed) => {
			const context = await browser.newContext();
			t.after(() => context.close());
			if (closed) await context.addInitScript(closedNetwork);
			const page = await context.newPage();
			await page.goto(host.links.player);
			await page.getByLabel("Имя", { exact: true }).fill(name);
			await page.getByRole("button", { name: "Войти" }).click();
			return page;
		};
		const started = performance.now();
		let state = [];
		const passed = () => Math.round((performance.now() - started) / 1000);
		for (; !(await roster()).frozen; await sleep(1000)) assert.ok(passed() < 120, "The program has not noticed");
		t.diagnostic(`noticed after ${passed()} s, ${lines} lines`);
		// Real ones let about two dozen packets through.
		limit = 18;
		const owner = await browser.newPage();
		t.after(() => owner.close());
		await owner.goto(host.links.local_owner);
		await owner.getByRole("button", { name: "Войти" }).click();
		await owner.getByRole("button", { name: "Начать раунд" }).click();
		await enter("Игрок");
		for (; !(await roster()).guests.some((g) => g.name === "Игрок" && g.path === "direct"); await sleep(250)) assert.ok(passed() < 180, "No direct channel");
		t.diagnostic(`a player is in after ${passed()} s`);
		// Somebody without a direct way is not refused: the server carries the game as long as the line lives.
		const other = await enter("Другой", true);
		await other.locator("body.online").waitFor({ timeout: 60000 });
		assert.equal(await other.getByText("Не получилось подключиться").count(), 0);
		assert.ok((await roster()).guests.some((g) => g.name === "Игрок" && g.path === "direct"));

		// More players at once than one line can carry. The program changes lines in time: everybody gets in, and the
		// one who plays through the server does not notice.
		const crowd = ["Аня", "Борис", "Вера", "Глеб", "Даша", "Егор", "Жанна", "Зоя"];
		const from = performance.now();
		const drops = () => state.find((g) => g.name === "Другой")?.drops;
		state = (await roster()).guests;
		const dropped = drops();
		const began = lines;
		await Promise.all(crowd.map((name) => enter(name)));
		for (; !crowd.every((name) => state.some((g) => g.name === name && g.path === "direct")); await sleep(500)) {
			state = (await roster()).guests;
			assert.ok(performance.now() - from < 150000, JSON.stringify(state.map((g) => [g.name, g.path])));
		}
		t.diagnostic(`eight more are on the direct way after ${Math.round((performance.now() - from) / 1000)} s, ${lines - began} lines`);
		for (let press = 1; press <= 15; press++) {
			await other.getByRole("button", { name: "Добавить очко" }).click();
			await other.locator("#score").filter({ hasText: new RegExp(`^${press}$`) }).waitFor({ timeout: 10000 });
		}
		await sleep(40000);
		state = (await roster()).guests;
		assert.equal(drops(), dropped, "The change of lines was noticed");
		assert.equal(state.find((g) => g.name === "Другой").path, "relay");
		t.diagnostic(`${lines - began} lines by the end`);
	});
	// The provider's limit runs out later: the direct channel is open, the server's last word before the move is lost.
	for (const [id, inside] of [["showbase.test-game", ""], ["lotomal", "Ждём начала игры"], ["quiz-board", "Ведущий ещё выбирает пак"]])
		test(`in the middle of the move, ${id}`, { timeout: 90000 }, async (t) => {
			const lab = await stand({ SHOWBASE_GAME_ID: id, SHOWBASE_TRANSPORT: "prefer-direct", SHOWBASE_ACCEPT_IP_EXPOSURE: "yes" });
			t.after(() => lab.close());
			const device = await lab.setup("move");
			await lab.relay();
			const host = await lab.host(device);
			await host.ready("room_online");
			const page = await browser.newPage();
			t.after(() => page.close());
			let lines = 0;
			await page.routeWebSocket(/\/room/, (ws) => {
				lines++;
				const server = ws.connectToServer();
				let cut = false;
				// This page asks once about the line as soon as it is in.
				let pings = lines > 1 ? 0 : inside ? 1 : 2;
				ws.onMessage((m) => {
					if (String(m).includes('"ping"')) cut ||= --pings === 0;
					if (!cut) server.send(m);
				});
				server.onMessage((m) => { if (!cut) ws.send(m); });
				ws.onClose(() => {});
				server.onClose((code, reason) => { if (!cut) void ws.close({ code, reason }); });
			});
			const started = performance.now();
			await page.goto(host.links.player);
			if (!inside) {
				await page.getByLabel("Имя", { exact: true }).fill("Игрок");
				await page.getByRole("button", { name: "Войти" }).click();
			}
			for (let guests = []; guests[0]?.path !== "direct"; await sleep(250)) {
				const answer = once(host.child, "message", { signal: AbortSignal.timeout(15000) });
				host.child.send("roster");
				guests = (await answer)[0].guests;
				assert.ok(performance.now() - started < 30000, "The game stands still next to an open channel");
			}
			await (inside ? page.getByText(inside).first() : page.locator("body.online")).waitFor();
			t.diagnostic(`plays after ${Math.round((performance.now() - started) / 1000)} s, ${lines} lines`);
		});
	// The player sits behind such a provider, and no direct way exists either: the page changes its lines in time and plays
	// through the server. The last game has a direct way and ends there.
	const games = [["showbase.test-game", ""], ["lotomal", "Ждём начала игры"], ["wheel-show", "Ведущий готовит раунд."], ["poker-table", "За стол сажает ведущий."], ["quiz-board", "Ведущий ещё выбирает пак"]];
	for (const [id, inside] of games)
		test(`the player's line, ${id}`, { timeout: 120000 }, async (t) => {
			const lab = await stand({ SHOWBASE_GAME_ID: id, SHOWBASE_TRANSPORT: "prefer-direct", SHOWBASE_ACCEPT_IP_EXPOSURE: "yes" });
			t.after(() => lab.close());
			const device = await lab.setup("frozen");
			await lab.relay();
			const host = await lab.host(device);
			await host.ready("room_online");
			const context = await browser.newContext();
			t.after(() => context.close());
			const direct = id === "quiz-board";
			if (!direct) await context.addInitScript(closedNetwork);
			const page = await context.newPage();
			let lines = 0, frozen = 0;
			await page.routeWebSocket(/\/room/, (ws) => {
				// The first line ends soon, to save time here; the others carry 16 KB or 18 messages.
				const most = lines++ ? 18 : 3;
				const server = ws.connectToServer();
				let got = 0, bytes = 0, dead = false;
				const through = () => {
					if (!dead && (got > most || bytes > 16000)) { dead = true; frozen++; }
					return !dead;
				};
				ws.onMessage((m) => { if (through()) server.send(m); });
				server.onMessage((m) => { got++; bytes += Buffer.byteLength(m); if (through()) ws.send(m); });
				ws.onClose((code, reason) => { if (!dead) void server.close({ code: code === 1000 ? 1000 : undefined, reason }); });
				server.onClose((code, reason) => { if (!dead) void ws.close({ code, reason }); });
			});
			const started = performance.now();
			await page.goto(host.links.player);
			if (!inside) {
				await page.getByLabel("Имя", { exact: true }).fill("Игрок");
				await page.getByRole("button", { name: "Войти" }).click();
			}
			const player = async () => {
				const answer = once(host.child, "message", { signal: AbortSignal.timeout(15000) });
				host.child.send("roster");
				return (await answer)[0].guests.find((g) => g.role === "player");
			};
			const there = inside ? page.getByText(inside).first() : page.locator("body.online");
			for (; frozen < 1; await sleep(100)) assert.ok(performance.now() - started < 30000, "The first line did not freeze");
			for (; lines < 2; await sleep(100)) assert.ok(performance.now() - started < 45000, "No second line");
			await there.waitFor({ timeout: 10000 });
			t.diagnostic(`plays after ${Math.round((performance.now() - started) / 1000)} s`);
			if (direct) {
				for (; (await player())?.path !== "direct"; await sleep(250)) assert.ok(performance.now() - started < 60000, "The player never got a direct channel");
				assert.equal(frozen, 1);
				return;
			}
			await sleep(2000);
			const { drops } = await player();
			const from = lines;
			if (!inside) {
				const owner = await browser.newPage();
				t.after(() => owner.close());
				await owner.goto(host.links.local_owner);
				await owner.getByRole("button", { name: "Войти" }).click();
				await owner.getByRole("button", { name: "Начать раунд" }).click();
				for (let press = 1; press <= 30; press++) {
					await page.getByRole("button", { name: "Добавить очко" }).click();
					await page.locator("#score").filter({ hasText: new RegExp(`^${press}$`) }).waitFor({ timeout: 10000 });
				}
			}
			await sleep(25000);
			assert.deepEqual(await player().then((g) => ({ path: g.path, drops: g.drops })), { path: "relay", drops });
			assert.ok(frozen <= 2, `${frozen} lines were frozen: the first one and the old one that is put to the test`);
			assert.ok(lines > from, "The lines change");
			t.diagnostic(`${lines - from} lines in half a minute`);

			// The tab remembers what its network is like.
			const before = performance.now();
			await page.reload();
			await there.waitFor({ timeout: 5000 });
			t.diagnostic(`back after a reload in ${((performance.now() - before) / 1000).toFixed(1)} s`);
		});
});

// The change of the organizer's line at its weakest moments. Somebody who plays through the server must not notice.
test("a provider spoils the change of the organizer's line", { timeout: 120000 }, async (t) => {
	const lab = await stand({ SHOWBASE_GAME_ID: "showbase.test-game", SHOWBASE_TRANSPORT: "prefer-direct", SHOWBASE_ACCEPT_IP_EXPOSURE: "yes" });
	t.after(() => lab.close());
	const device = await lab.setup("spoiled");
	await lab.relay();
	const sockets = new Set();
	let lines = 0, spoil = "", spoiled = 0, current;
	const provider = createServer((client) => {
		const line = { dead: false, got: 0 };
		const limit = ++lines === 1 ? 2 : Number.POSITIVE_INFINITY;
		const act = spoil;
		spoil = "";
		if (act === "old") {
			// The line in use freezes just before the next one is there.
			current.dead = true;
			spoiled++;
		}
		const server = connect(lab.door(), "127.0.0.1");
		if (act !== "next") current = line;
		server.on("data", (data) => {
			line.got++;
			// The server has let the next line in, and the program never hears of it.
			if (act === "next" && data.toString("latin1").includes("registered")) {
				spoiled++;
				client.destroy();
				server.destroy();
				return;
			}
			if (!line.dead && line.got <= limit) client.write(data);
		});
		client.on("data", (data) => {
			if (!line.dead && line.got <= limit) server.write(line.got ? data : Buffer.from(data.toString("latin1").replace(/^Host: .*$/im, `Host: 127.0.0.1:${lab.base.SHOWBASE_PORT}`), "latin1"));
		});
		for (const socket of [client, server]) {
			sockets.add(socket);
			socket.on("error", () => {});
		}
		client.on("close", () => server.destroy());
		server.on("close", () => { if (!line.dead && line.got <= limit) client.destroy(); });
	});
	provider.listen(0, "127.0.0.1");
	await once(provider, "listening");
	t.after(() => {
		provider.close();
		for (const socket of sockets) socket.destroy();
	});
	device.env.SHOWBASE_RELAY_ORIGIN = await lab.through(provider.address().port);
	const host = await lab.host(device);
	const roster = async () => {
		const answer = once(host.child, "message", { signal: AbortSignal.timeout(15000) });
		host.child.send("roster");
		return (await answer)[0];
	};
	const online = () => host.events.filter((e) => e.event === "room_online").length;
	for (const until = Date.now() + 50000; !(await roster()).frozen || online() < 2; await sleep(250)) assert.ok(Date.now() < until, "The program has not noticed");
	const player = await lab.enter({ code: host.code, links: host.links }, "player", undefined, "Игрок");
	const answered = [];
	player.ws.on("message", (raw) => { const m = JSON.parse(raw); if (m.type === "pong") answered.push(m.id); });
	const asked = [];
	const ask = async (times) => {
		for (let n = 0; n < times; n++) {
			const id = randomUUID();
			asked.push(id);
			player.send({ v: 1, type: "ping", id });
			await sleep(120);
		}
	};
	for (const [n, act] of ["old", "next", "old", "next"].entries()) {
		spoil = act;
		await ask(20);
		for (const until = Date.now() + 15000; answered.length < asked.length; await sleep(50)) assert.ok(Date.now() < until, `${act}: ${answered.length} answers of ${asked.length}`);
		assert.equal(spoiled, n + 1, act);
	}
	assert.deepEqual(answered, asked, "Every question once and in order");
	assert.equal(player.ws.readyState, 1);
	assert.equal(online(), 2, "The room has not gone down");
	assert.equal((await roster()).guests.length, 1);
});

describe("a refused direct connection", { concurrency: atOnce(3) }, () => {
	for (const [id, inside] of [["lotomal", "Ждём начала игры"], ["quiz-board", "Ведущий ещё выбирает пак"], ["wheel-show", "Ведущий готовит раунд."], ["poker-table", "За стол сажает ведущий."]])
		test(id, { timeout: 120000 }, async (t) => {
			const lab = await stand({ SHOWBASE_GAME_ID: id, SHOWBASE_TRANSPORT: "direct-only", SHOWBASE_ACCEPT_IP_EXPOSURE: "yes" });
			t.after(() => lab.close());
			const device = await lab.setup("refusal");
			await lab.relay();
			const host = await lab.host(device);
			await host.ready("room_online");
			const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
			t.after(() => context.close());
			await context.addInitScript(closedNetwork);
			const page = await context.newPage();
			page.setDefaultTimeout(30000);
			await page.goto(host.links.player);
			// The advice comes with the first refusal, the button after the page's own second attempt.
			await page.getByText("Пробуем ещё раз…", { exact: false }).first().waitFor();
			await sleep(2000);
			assert.ok(await page.getByText("Выключите VPN, если он включён").first().isVisible(), "The advice stays during the second attempt");
			const retry = page.getByRole("button", { name: "Попробовать ещё раз" });
			await retry.waitFor();
			await page.evaluate(() => localStorage.setItem("open", "yes"));
			await retry.click();
			await page.getByText(inside).first().waitFor();

			// The same player loses the network in the middle of the evening.
			await page.evaluate(() => localStorage.setItem("open", "no"));
			await page.reload();
			await page.getByText("игра продолжится сама", { exact: false }).first().waitFor({ timeout: 45000 });
			await page.evaluate(() => localStorage.setItem("open", "yes"));
			await page.getByText(inside).first().waitFor();
			await page.getByText("игра продолжится сама", { exact: false }).first().waitFor({ state: "hidden" });
		});
});

// One address that never answers (a dead IPv6 route, closed UDP) must not eat the time given to the connection:
// both sides go on with the addresses they already know.
describe("a STUN server that keeps silent", { concurrency: atOnce(4) }, () => {
	const games = [["showbase.test-game", ""], ["lotomal", "Ждём начала игры"], ["quiz-board", "Ведущий ещё выбирает пак"], ["wheel-show", "Ведущий готовит раунд."], ["poker-table", "За стол сажает ведущий."]];
	for (const [id, inside] of games)
		test(id, { timeout: 60000 }, async (t) => {
			const silent = createSocket("udp4").bind(0, "127.0.0.1");
			await once(silent, "listening");
			t.after(() => silent.close());
			const lab = await stand({ SHOWBASE_GAME_ID: id, SHOWBASE_TRANSPORT: "direct-only", SHOWBASE_ACCEPT_IP_EXPOSURE: "yes" });
			t.after(() => lab.close());
			const device = await lab.setup("silent");
			device.env.SHOWBASE_STUN = `stun:127.0.0.1:${silent.address().port}`;
			await lab.relay();
			const host = await lab.host(device);
			await host.ready("room_online");
			const page = await browser.newPage();
			t.after(() => page.close());
			const started = performance.now();
			await page.goto(host.links.player);
			if (id === "showbase.test-game") {
				await page.getByLabel("Имя", { exact: true }).fill("Игрок");
				await page.getByRole("button", { name: "Войти" }).click();
				await page.locator("#transport").filter({ hasText: "Прямой WebRTC" }).waitFor({ state: "attached", timeout: 11500 });
			} else await page.getByText(inside).first().waitFor({ timeout: 11500 });
			t.diagnostic(`${Math.round(performance.now() - started)} ms`);
		});
});

// Every new link of the organizer stops the previous one. The window that already stands there gets the new link as
// a #fragment: it enters with it when its own was spent, and plays on undisturbed when it is in the room.
describe("the organizer's screen with a spent link", { concurrency: atOnce(3) }, () => {
	for (const [id, inside] of [["lotomal", "Начать игру"], ["quiz-board", "Библиотека паков"], ["wheel-show", "Начать раунд"], ["poker-table", "Начать турнир"]])
		test(id, { timeout: 60000 }, async (t) => {
			const lab = await stand({ SHOWBASE_GAME_ID: id });
			t.after(() => lab.close());
			const device = await lab.setup("spent");
			await lab.relay();
			const host = await lab.host(device);
			await host.ready("room_online");
			const page = await browser.newPage();
			t.after(() => page.close());
			page.setDefaultTimeout(20000);
			const link = new URL(host.links.local_owner);
			const invite = link.hash.slice(1);
			link.hash = "0".repeat(64);
			await page.goto(link.href);
			await page.getByText("Ссылка устарела").first().waitFor();
			await page.evaluate((fresh) => (location.hash = fresh), invite);
			await page.getByText(inside).first().waitFor();
			await page.evaluate(() => {
				window.untouched = true;
				location.hash = "1".repeat(64);
			});
			await sleep(500);
			assert.equal(await page.evaluate(() => `${window.untouched} ${location.hash}`), "true ");
		});
});

// The organizer lets a player go: the page says so and keeps saying it. The link has nothing to do with it.
describe("a player the organizer has removed", { concurrency: atOnce(3) }, () => {
	for (const [id, inside] of [["lotomal", "Ждём начала игры"], ["quiz-board", "Ведущий ещё выбирает пак"], ["wheel-show", "Ведущий готовит раунд."], ["poker-table", "За стол сажает ведущий."]])
		test(id, { timeout: 60000 }, async (t) => {
			const lab = await stand({ SHOWBASE_GAME_ID: id });
			t.after(() => lab.close());
			const device = await lab.setup("removed");
			await lab.relay();
			const host = await lab.host(device);
			await host.ready("room_online");
			const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
			t.after(() => page.close());
			page.setDefaultTimeout(20000);
			await page.goto(host.links.player);
			await page.getByText(inside).first().waitFor();
			const db = new DatabaseSync(join(device.env.SHOWBASE_DATA, "room.sqlite"), { readOnly: true });
			const guest = db.prepare("SELECT id FROM sessions WHERE role='player'").get();
			db.close();
			host.child.send({ kick: guest.id });
			const words = page.getByText("Ведущий убрал вас из лобби.").filter({ visible: true }).first();
			await words.waitFor();
			await sleep(6000);
			assert.ok(await words.isVisible(), "The reason has disappeared from the page");
			assert.ok(!(await page.evaluate(() => document.body.innerText)).includes("Ссылка устарела"));
			await page.reload();
			await words.waitFor();
		});
});
