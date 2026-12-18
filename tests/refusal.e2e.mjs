// A network that lets nobody through: a newcomer gets advice and one more try, somebody who already plays
// is connected again by itself as soon as the network allows it.
import test, { after, before, describe } from "node:test";
import { chromium } from "playwright-core";
import { stand } from "./stand.mjs";

let browser;
before(async () => {
	browser = await chromium.launch({ channel: process.env.SHOWBASE_BROWSER ?? "chrome" });
});
after(() => browser.close());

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
			// The closed network: the answer reaches the organizer, but holds no address to connect to.
			await context.addInitScript(() => {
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
			});
			const page = await context.newPage();
			page.setDefaultTimeout(30000);
			await page.goto(host.links.player);
			const retry = page.getByRole("button", { name: "Попробовать ещё раз" });
			await retry.waitFor();
			await page.getByText("Выключите VPN, если он включён").first().waitFor();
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
