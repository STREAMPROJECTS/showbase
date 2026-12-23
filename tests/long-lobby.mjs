// One lobby for a whole evening: Lotomal rounds one after another, and in the middle of every round something
// that happens in life. Nobody may lose a card, a mark or a drawn number, and the Host must not grow.
// node tests/long-lobby.mjs [minutes]
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { browserArgs } from "./cloudflare.mjs";
import { freePort, sleep, stand } from "./stand.mjs";

const minutes = Number(process.argv[2] ?? 1);
assert.ok(minutes > 0 && minutes <= 120, "Expected 1–120 minutes");
const lab = await stand({
	SHOWBASE_GAME_ID: "lotomal",
	SHOWBASE_TRANSPORT: "prefer-direct",
	SHOWBASE_ACCEPT_IP_EXPOSURE: "yes",
	// The installed Host keeps its local address over a restart, and so do the organizer's pages and OBS.
	SHOWBASE_LOCAL_PORT: String(await freePort()),
});
let browser;
let where = "start";
const started = Date.now();
const rows = [];
try {
	const device = await lab.setup("long");
	let relay = await lab.relay();
	let host = await lab.host(device);
	await host.ready("room_online");
	const links = host.links;
	browser = await chromium.launch({ channel: process.env.SHOWBASE_BROWSER ?? "chrome", args: browserArgs });
	const errors = [];
	const open = async (url, phone) => {
		const context = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 800 } });
		const page = await context.newPage();
		page.setDefaultTimeout(30000);
		page.on("pageerror", (error) => errors.push(error.message));
		page.on("dialog", (dialog) => dialog.accept());
		await page.goto(url);
		return page;
	};
	const owner = await open(links.local_owner);
	await owner.getByRole("button", { name: "Начать игру" }).waitFor();
	const players = await Promise.all([1, 2, 3].map(() => open(links.player, true)));
	await owner.getByText("4 / 1000").waitFor();
	const operator = await open(links.admin);
	await operator.getByText("Панель ведущего").waitFor();
	const overlay = await open(links.local_overlay);

	// A barrel called while the Host is away is refused in words, and the operator presses it again.
	async function draw(number, player) {
		const refused = operator.locator(".sb-dialog").getByRole("button", { name: "Понятно" });
		const shown = player.locator("#gameDrawnList").getByText(String(number), { exact: true }).first();
		for (let i = 0; i < 4; i++) {
			await operator.getByRole("button", { name: String(number), exact: true }).click();
			const passed = await Promise.any([shown.waitFor().then(() => true), refused.waitFor().then(() => false)]);
			if (passed) return;
			await refused.click();
			repeats++;
		}
		throw Error(`Barrel ${number} was refused four times`);
	}
	let repeats = 0;
	const troubles = [
		["игрок обновил страницу", (player) => player.reload().then(() => {})],
		["Host упал и перезапустился", async () => {
			host.child.kill("SIGKILL");
			await host.done;
			await sleep(1500);
			host = await lab.host(device);
			await host.ready("room_online");
		}],
		// Nobody is thrown out: three barrels are drawn with the site away, then it returns.
		["сайт пропал на 5 секунд", async () => {
			// The game goes on without the site only for those who are in directly: three players and the operator.
			for (const end = Date.now() + 20000; (await host.stats()).rtc.ready < 4; await sleep(200))
				assert.ok(Date.now() < end, "Somebody stays on the server though a direct way is open");
			relay.child?.kill("SIGKILL");
			await relay.stop();
			await sleep(1000);
			return async () => {
				await sleep(4000);
				relay = await lab.relay();
			};
		}],
		["ведущий, оператор и OBS обновили страницы", () => Promise.all([owner.reload(), operator.reload(), overlay.reload()]).then(() => {})],
	];
	for (let round = 0; round < troubles.length || Date.now() - started < minutes * 60000; round++) {
		const [trouble, happens] = troubles[round % troubles.length];
		const begun = Date.now();
		const player = players[round % players.length];
		where = `round ${round + 1}: start`;
		// After a round the organizer goes back from the table to the lobby, as in the original.
		if (round) await owner.locator("#gameScreen.active [onclick='leaveGame()']").click();
		await owner.getByRole("button", { name: "Начать игру" }).click();
		await player.getByText("0 / 90").waitFor();
		// Pressed on a panel that still shows the last round, a number of it would ask «Убрать бочонок?».
		await operator.locator("#drawnCount").getByText("0", { exact: true }).waitFor({ timeout: 5000 });
		const numbers = await player.locator(".cell[data-number]").evaluateAll((cells) => cells.map((cell) => Number(cell.dataset.number)));
		assert.equal(numbers.length, 15);
		const marked = player.locator(".cell.marked[data-number], .cell[data-number][aria-pressed='true']");
		let ends;
		for (const [i, number] of numbers.entries()) {
			if (i === 10) await ends?.();
			if (i === 7) {
				where = `round ${round + 1}: ${trouble}`;
				// A mark of the last split second has not reached the organizer yet: after a reload the player sees the
				// number unmarked and presses it again. Here only what the Host has confirmed is looked after.
				await owner.getByText("7/15").first().waitFor();
				ends = await happens(player);
				await player.getByText("7 / 90").waitFor();
				assert.equal(await marked.count(), 7, `Marks after «${trouble}»`);
			}
			where = `round ${round + 1}: barrel ${i + 1} (${trouble})`;
			await draw(number, player);
			await player.locator(`.cell[data-number="${number}"]`).click();
			await player.getByText(`${i + 1} / 90`).waitFor();
		}
		where = `round ${round + 1}: victory`;
		await player.locator("#winModal.show").waitFor();
		await player.getByRole("button", { name: "Отлично!" }).click();
		await overlay.locator("#lastBarrel").getByText(String(numbers.at(-1)), { exact: true }).waitFor({ state: "attached" });
		const finished = await host.ready("round_finished");
		assert.equal(finished.drawn, 15);
		const { rss } = await host.stats();
		rows.push({ trouble, repeats, seconds: Math.round((Date.now() - begun) / 1000), hostMB: Math.round(rss / 1048576) });
		repeats = 0;
		console.log(JSON.stringify({ round: round + 1, ...rows.at(-1) }));
	}
	assert.deepEqual(errors, []);
	// The first rounds warm the process up; a restarted Host starts small again, so compare like with like.
	const calm = rows.slice(troubles.length).map((row) => row.hostMB);
	if (calm.length >= 8) assert.ok(Math.max(...calm.slice(-4)) - Math.max(...calm.slice(0, 4)) < 60, `The Host grows: ${calm.join(", ")} MB`);
	console.log(`PASS ${rows.length} rounds in one lobby over ${Math.round((Date.now() - started) / 60000)} min: cards, marks and barrels survived every break`);
} catch (error) {
	console.error(`At ${where}`);
	for (const page of browser?.contexts().flatMap((context) => context.pages()) ?? [])
		console.error("-", (await page.evaluate(() => document.body.innerText.replace(/\s+/g, " ").slice(0, 400)).catch(() => "closed")).replace(/[0-9A-F]{8}/g, "<code>"));
	throw error;
} finally {
	await browser?.close();
	await lab.close();
}
