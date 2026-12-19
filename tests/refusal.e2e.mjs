// A network that lets nobody through directly: the server carries the game and the player notices nothing. In a room
// without the server a newcomer gets advice and one more try, somebody who already plays is connected again by itself.
import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import { once } from "node:events";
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

describe("a closed network and the server", { concurrency: 2 }, () => {
	for (const [id, inside] of [["lotomal", "Ждём начала игры"], ["quiz-board", "Ведущий ещё выбирает пак"]])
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
			const answer = once(host.child, "message", { signal: AbortSignal.timeout(3000) });
			host.child.send("roster");
			const [{ guests, waiting }] = await answer;
			assert.deepEqual([guests.length, guests[0].path, guests[0].drops, waiting], [1, "relay", 0, []]);
		});
});

describe("a refused direct connection", { concurrency: 2 }, () => {
	for (const [id, inside] of [["lotomal", "Ждём начала игры"], ["quiz-board", "Ведущий ещё выбирает пак"]])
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
describe("a STUN server that keeps silent", { concurrency: 3 }, () => {
	const games = [["showbase.test-game", ""], ["lotomal", "Ждём начала игры"], ["quiz-board", "Ведущий ещё выбирает пак"]];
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
describe("the organizer's screen with a spent link", { concurrency: 2 }, () => {
	for (const [id, inside] of [["lotomal", "Начать игру"], ["quiz-board", "Библиотека паков"]])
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
