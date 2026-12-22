// The free server has a daily quota, and people leave tabs open. A tab in the background wakes up once a minute and
// must keep its seat; a link opened too early works once the organizer comes; a lobby that has been away for long is asked rarely, and a hidden tab does not ask at all.
import assert from "node:assert/strict";
import test, { after, before, describe } from "node:test";
import { chromium } from "playwright-core";
import { WebSocket } from "ws";
import { sleep, stand } from "./stand.mjs";

let browser;
before(async () => {
	browser = await chromium.launch({ channel: process.env.SHOWBASE_BROWSER ?? "chrome" });
});
after(() => browser.close());

describe("a tab nobody looks at", { concurrency: 2 }, () => {
	for (const [id, inside] of [["showbase.test-game", ""], ["lotomal", "Ждём начала игры"], ["quiz-board", "Ведущий ещё выбирает пак"], ["wheel-show", "Ведущий готовит раунд."], ["poker-table", "За стол сажает ведущий."]])
		test(id, { timeout: 90000 }, async (t) => {
			const lab = await stand({ SHOWBASE_GAME_ID: id });
			t.after(() => lab.close());
			const device = await lab.setup("patience");
			await lab.relay();
			const host = await lab.host(device);
			await host.ready("room_online");
			const site = new URL(host.links.player).origin;
			const near = site.replace("http:", "ws:");
			const context = await browser.newContext();
			t.after(() => context.close());
			await context.addInitScript(() => {
				delete window.RTCPeerConnection;
				window.away = false;
				Object.defineProperty(document, "hidden", { get: () => window.away });
			});
			const page = await context.newPage();
			await page.clock.install();
			// The pages believe that they talk to the public server, which answers "keepalive" by itself.
			await page.route(`${site}/**`, async (route) => {
				if (!["document", "script"].includes(route.request().resourceType())) return route.continue();
				const response = await route.fetch();
				await route.fulfill({ response, body: (await response.text()).replaceAll(near, "wss://patience.workers.dev") });
			});
			let opened = 0;
			let gone = true;
			const lines = new Set();
			await page.routeWebSocket(/patience\.workers\.dev/, (ws) => {
				opened++;
				if (gone) return void ws.close({ code: 1013 });
				const server = new WebSocket(`${near}/room`, { origin: site });
				const early = [];
				lines.add(ws);
				server.on("open", () => { for (const m of early.splice(0)) server.send(m); });
				server.on("message", (m) => ws.send(m.toString()));
				server.on("close", () => void ws.close({ code: 1000 }).catch(() => {}));
				server.on("error", () => {});
				ws.onMessage((m) => {
					if (m === "showbase:keepalive") ws.send("showbase:alive");
					else if (server.readyState === WebSocket.OPEN) server.send(m);
					else early.push(m);
				});
				ws.onClose(() => { lines.delete(ws); server.close(); });
			});
			await page.goto(host.links.player);
			if (!inside) {
				await page.getByLabel("Имя", { exact: true }).fill("Игрок");
				await page.getByRole("button", { name: "Войти" }).click();
			}
			const there = inside ? page.getByText(inside).first() : page.locator("body.online");
			// The link was opened five minutes before the organizer came.
			for (let n = 0; n < 30; n++) await page.clock.fastForward(10000);
			assert.equal(await there.isVisible(), false);
			// The browser does not tell the page why the server opens no line, so the page names both reasons.
			assert.ok(await page.getByText("Возможно, лобби уже закрыто").first().isVisible(), "The page says why nothing happens");
			gone = false;
			// The clock jumps until the page asks again; the answers of the real Host take real time.
			for (const from = opened; opened === from; await sleep(50)) await page.clock.fastForward(10000);
			await there.waitFor({ timeout: 8000 });
			opened = 1;

			// A hidden tab: every timer runs once a minute.
			for (let minute = 0; minute < 8; minute++) {
				await page.clock.fastForward(60000);
				await sleep(400);
			}
			assert.equal(opened, 1, "a healthy line was dropped");
			await there.waitFor();

			// The lobby is gone, and the tab stays open for an hour.
			gone = true;
			const hour = async () => {
				const from = opened;
				for (let n = 0; n < 360; n++) await page.clock.fastForward(10000);
				return opened - from;
			};
			for (const ws of lines) await ws.close({ code: 4010 });
			const looked = await hour();
			await page.evaluate(() => { window.away = true; });
			await page.clock.fastForward(400000);
			const hidden = await hour();
			t.diagnostic(`attempts in an hour: ${looked}, in a hidden tab: ${hidden}`);
			assert.ok(looked >= 20 && looked <= 60, `${looked} attempts in an hour`);
			assert.equal(hidden, 0);

			// The reader comes back to the tab, and the lobby is there again.
			gone = false;
			const back = opened;
			await page.evaluate(() => { window.away = false; document.dispatchEvent(new Event("visibilitychange")); });
			await there.waitFor();
			await page.waitForFunction(() => !/прервалась|Переподключаемся/.test(document.body.innerText));
			assert.equal(opened, back + 1);
		});
});
