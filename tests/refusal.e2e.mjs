// A network that lets nobody through directly: the server carries the game and the player notices nothing. In a room
// without the server a newcomer gets advice and one more try, somebody who already plays is connected again by itself.
import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { connect, createServer } from "node:net";
import test, { after, before, describe } from "node:test";
import { chromium } from "playwright-core";
import { sleep, stand } from "./stand.mjs";

let browser;
before(async () => {
	browser = await chromium.launch({ channel: process.env.SHOWBASE_BROWSER ?? "chrome" });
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

describe("a closed network and the server", { concurrency: 3 }, () => {
	for (const [id, inside] of [["lotomal", "Ждём начала игры"], ["quiz-board", "Ведущий ещё выбирает пак"], ["wheel-show", "Ведущий готовит раунд."]])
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
describe("the server's path goes silent", { concurrency: 4 }, () => {
	for (const [id, inside] of [["showbase.test-game", ""], ["lotomal", "Ждём начала игры"], ["quiz-board", "Ведущий ещё выбирает пак"], ["wheel-show", "Ведущий готовит раунд."]])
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

// Some providers let a connection to a foreign server carry a few kilobytes, and then both directions go silent while
// the connection stays. Here the third message of the server is one too many: the game does not fit, the way to a
// direct channel does.
describe("a provider freezes the line to the server", { concurrency: 3 }, () => {
	// The organizer sits behind such a provider: the program notices it and looks for a direct way to everybody first.
	test("the organizer's own line", { timeout: 200000 }, async (t) => {
		const lab = await stand({ SHOWBASE_GAME_ID: "showbase.test-game", SHOWBASE_TRANSPORT: "prefer-direct", SHOWBASE_ACCEPT_IP_EXPOSURE: "yes" });
		t.after(() => lab.close());
		const device = await lab.setup("provider");
		await lab.relay();
		const sockets = new Set();
		let lines = 0;
		const provider = createServer((client) => {
			lines++;
			const server = connect(Number(lab.base.SHOWBASE_PORT), "127.0.0.1");
			let got = 0;
			server.on("data", (data) => { if (++got <= 7) client.write(data); });
			// The relay answers only to its own address.
			client.on("data", (data) => {
				if (got <= 7) server.write(got ? data : Buffer.from(data.toString("latin1").replace(/^Host: .*$/im, `Host: 127.0.0.1:${lab.base.SHOWBASE_PORT}`), "latin1"));
			});
			for (const socket of [client, server]) {
				sockets.add(socket);
				socket.on("error", () => {});
			}
			client.on("close", () => server.destroy());
			server.on("close", () => { if (got <= 7) client.destroy(); });
		});
		provider.listen(0, "127.0.0.1");
		await once(provider, "listening");
		t.after(() => {
			provider.close();
			for (const socket of sockets) socket.destroy();
		});
		device.env.SHOWBASE_RELAY_ORIGIN = `ws://127.0.0.1:${provider.address().port}`;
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
		const passed = () => Math.round((performance.now() - started) / 1000);
		for (; !(await roster()).frozen; await sleep(1000)) assert.ok(passed() < 120, "The program has not noticed");
		t.diagnostic(`noticed after ${passed()} s, ${lines} lines`);
		await enter("Игрок");
		for (; !(await roster()).guests.some((g) => g.name === "Игрок" && g.path === "direct"); await sleep(250)) assert.ok(passed() < 180, "No direct channel");
		t.diagnostic(`a player is in after ${passed()} s`);
		// Somebody without a direct way is not refused: the server carries the game as long as the line lives.
		const other = await enter("Другой", true);
		await other.locator("body.online").waitFor({ timeout: 60000 });
		assert.equal(await other.getByText("Не получилось подключиться").count(), 0);
		assert.ok((await roster()).guests.some((g) => g.name === "Игрок" && g.path === "direct"));
	});
	for (const [id, inside] of [["showbase.test-game", ""], ["lotomal", "Ждём начала игры"], ["quiz-board", "Ведущий ещё выбирает пак"], ["wheel-show", "Ведущий готовит раунд."]])
		test(id, { timeout: 150000 }, async (t) => {
			const lab = await stand({ SHOWBASE_GAME_ID: id, SHOWBASE_TRANSPORT: "prefer-direct", SHOWBASE_ACCEPT_IP_EXPOSURE: "yes" });
			t.after(() => lab.close());
			const device = await lab.setup("frozen");
			await lab.relay();
			const host = await lab.host(device);
			await host.ready("room_online");
			const context = await browser.newContext();
			t.after(() => context.close());
			const page = await context.newPage();
			let lines = 0;
			await page.routeWebSocket(/\/room/, (ws) => {
				lines++;
				const server = ws.connectToServer();
				let got = 0;
				ws.onMessage((m) => { if (got <= 2) server.send(m); });
				server.onMessage((m) => { if (++got <= 2) ws.send(m); });
				ws.onClose(() => {});
				server.onClose((code, reason) => { if (got <= 2) void ws.close({ code, reason }); });
			});
			const started = performance.now();
			await page.goto(host.links.player);
			if (!inside) {
				await page.getByLabel("Имя", { exact: true }).fill("Игрок");
				await page.getByRole("button", { name: "Войти" }).click();
			}
			const roster = async () => {
				const answer = once(host.child, "message", { signal: AbortSignal.timeout(15000) });
				host.child.send("roster");
				return (await answer)[0].guests;
			};
			for (; (await roster())[0]?.path !== "direct"; await sleep(250)) assert.ok(performance.now() - started < 80000, "The player never got a direct channel");
			await (inside ? page.getByText(inside).first() : page.locator("body.online")).waitFor();
			t.diagnostic(`plays after ${Math.round((performance.now() - started) / 1000)} s, ${lines} lines`);
			assert.ok(lines <= 4, `${lines} lines`);

			// The tab remembers what its network is like: after a restart of the organizer's program it is in soon.
			const before = performance.now();
			await host.stop();
			const again = await lab.host(device);
			await again.ready("room_online");
			host.child = again.child;
			for (; (await roster())[0]?.path !== "direct"; await sleep(250)) assert.ok(performance.now() - before < 40000, "The player did not come back");
			t.diagnostic(`back after ${Math.round((performance.now() - before) / 1000)} s`);
		});
});

describe("a refused direct connection", { concurrency: 3 }, () => {
	for (const [id, inside] of [["lotomal", "Ждём начала игры"], ["quiz-board", "Ведущий ещё выбирает пак"], ["wheel-show", "Ведущий готовит раунд."]])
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
describe("a STUN server that keeps silent", { concurrency: 4 }, () => {
	const games = [["showbase.test-game", ""], ["lotomal", "Ждём начала игры"], ["quiz-board", "Ведущий ещё выбирает пак"], ["wheel-show", "Ведущий готовит раунд."]];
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
describe("the organizer's screen with a spent link", { concurrency: 3 }, () => {
	for (const [id, inside] of [["lotomal", "Начать игру"], ["quiz-board", "Библиотека паков"], ["wheel-show", "Начать раунд"]])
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
