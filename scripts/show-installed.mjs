// Installed Host check for running a show: a rehearsal with test players, operators, the one permanent OBS address,
// the journal of rounds and the cleanup of closed lobbies.
// Usage: node scripts/show-installed.mjs [--installer artifacts/Showbase-Alpha-Setup.exe]
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { chromium } from "playwright-core";
import { freePort } from "../tests/stand.mjs";

const at = process.argv.indexOf("--installer");
const installer = resolve(at > 0 ? process.argv[at + 1] : "artifacts/Showbase-Alpha-Setup.exe");
const root = await mkdtemp(resolve(process.env.SHOWBASE_INSTALL_TEST_TEMP || "dist", "show-install-"));
execFileSync(installer, ["--verify-install"], { env: { ...process.env, SHOWBASE_INSTALL_TEST_ROOT: root }, timeout: 60000, windowsHide: true });
const build = (await readdir(root, { withFileTypes: true })).find((d) => d.isDirectory() && /^\d+\.\d+\.\d+-/.test(d.name));
assert.ok(build, "Installer did not unpack a build");
const runtime = join(root, build.name, "runtime");
const profile = join(root, "profile");
const sitePort = await freePort();

let next, state, error, link, child, done, lines;
const rounds = [];
async function open() {
	child = spawn(join(runtime, "node.exe"), ["supervisor.mjs"], {
		cwd: runtime,
		windowsHide: true,
		env: { ...process.env, SHOWBASE_PROFILE: profile, SHOWBASE_PLATFORM_PORT: String(sitePort) },
		stdio: ["pipe", "pipe", "ignore"],
	});
	done = once(child, "exit");
	lines = createInterface({ input: child.stdout });
	lines.on("line", (line) => {
		const msg = JSON.parse(line);
		if (msg.type === "link") link = msg.url;
		if (msg.type === "state") state = msg;
		if (msg.type === "error") error = msg.message;
		if (msg.type === "round") rounds.push(msg);
		if (msg.type === "done") next?.();
	});
}
async function command(cmd, value, extra = {}) {
	error = undefined;
	await new Promise((ok, fail) => {
		const timer = setTimeout(() => fail(Error(`Timed out: ${cmd}`)), 30000);
		next = () => {
			clearTimeout(timer);
			ok();
		};
		child.stdin.write(`${JSON.stringify({ cmd, ...(value === undefined ? {} : { value }), ...extra })}\n`);
	});
	if (error) throw Error(error);
}
async function until(check, what, ms = 30000) {
	for (const deadline = Date.now() + ms; !(await check()); ) {
		if (Date.now() > deadline) throw Error(`Timed out waiting for ${what}`);
		await new Promise((ok) => setTimeout(ok, 100));
	}
}
async function linkFor(role) {
	link = undefined;
	await command("link", undefined, { role, open: false });
	assert.ok(link, `No link for ${role}`);
	return link;
}
const folders = async () => (existsSync(join(state.data, "rooms")) ? readdir(join(state.data, "rooms")) : []);

let browser;
try {
	await open();
	await until(() => state?.platformReady, "the local site");
	const scene = state.scene;
	assert.equal(scene, `http://127.0.0.1:${sitePort}/obs/`);
	await command("select", "lotomal");
	await command("install");
	browser = await chromium.launch({ channel: "chrome" });
	const errors = [];
	const page = async (url, viewport = { width: 1280, height: 800 }) => {
		const p = await (await browser.newContext({ viewport })).newPage();
		p.on("pageerror", (e) => errors.push(e.message));
		await p.goto(url);
		return p;
	};

	// OBS is set up before any lobby exists: the scene is there, empty and transparent.
	const obs = await page(scene, { width: 1920, height: 1080 });
	await obs.waitForTimeout(2500);
	assert.equal(await obs.locator("iframe").count(), 0);
	assert.equal(await obs.evaluate(() => getComputedStyle(document.body).backgroundColor), "rgba(0, 0, 0, 0)");
	assert.equal((await fetch(`${scene}now`)).status, 403, "Another site's page must not learn the scene's link");

	// ---- a rehearsal ----
	await command("start", "local", { rehearsal: true });
	await until(() => state.running && state.localReady, "the rehearsal");
	assert.equal(state.rehearsal, true);
	const owner = await page(await linkFor("local_owner"));
	await owner.getByText("4 / 1000").waitFor();
	const frame = obs.frameLocator("iframe");
	await frame.getByText("Аня (тест)").first().waitFor({ timeout: 20000 });
	await owner.getByRole("button", { name: "Начать игру" }).click();
	// The organizer draws barrels one after another; the test players cover their numbers by themselves and one wins.
	const operator = await page(await linkFor("admin"));
	await operator.getByText("Панель ведущего").waitFor();
	const winner = frame.locator("#winnerName");
	// A barrel pressed before the round has reached this page is refused: it is still there and is drawn later.
	const barrel = operator.locator(".grid-number:not(:disabled):not(.drawn)").first();
	for (const end = Date.now() + 90000; Date.now() < end && !(await winner.isVisible()); ) {
		await barrel.click({ timeout: 1000 }).catch(() => {});
		// The page takes ten commands a second at most.
		await operator.waitForTimeout(120);
	}
	await winner.waitFor();
	assert.match(await winner.innerText(), /\(тест\)/i);
	assert.equal(existsSync(join(state.data, "rounds.jsonl")), false, "A rehearsal left a result");
	assert.deepEqual(rounds, []);
	assert.equal((await folders()).length, 1);
	await command("stop");
	assert.deepEqual(await folders(), [], "A rehearsal left its folder");
	assert.equal(state.rehearsal, false);
	await until(async () => (await obs.locator("iframe").count()) === 0, "the empty scene after the rehearsal");
	console.log("PASS a rehearsal: three test players play a round by themselves; no result and no folder is left");

	// ---- a real lobby, and the same OBS source ----
	await command("start", "local");
	await until(() => state.running && state.localReady && state.online, "the lobby");
	assert.equal(state.rehearsal, false);
	await owner.goto(await linkFor("local_owner"));
	await owner.getByText("1 / 1000").waitFor();
	await frame.getByText(state.code.slice(0, 4)).first().waitFor({ timeout: 20000 });
	const player = await page(await linkFor("player"), { width: 390, height: 844 });
	await player.getByText("Ждём начала игры").waitFor();

	// Two operators with links of their own; one of them loses the controls at once and for good.
	const links = [await linkFor("admin"), await linkFor("admin")];
	const [vera, oleg] = [await page(links[0]), await page(links[1])];
	for (const p of [vera, oleg]) await p.getByText("Панель ведущего").waitFor();
	await until(() => state.operators.length === 2, "both operators in the list");
	assert.ok(!state.participants.some((p) => p.role === "admin"));
	const [gone] = state.operators;
	await command("kick", gone.id);
	assert.equal(state.operators.length, 1);
	await owner.getByRole("button", { name: "Начать игру" }).click();
	await player.getByText("0 / 90").waitFor();
	const working = [];
	for (const p of [vera, oleg]) {
		await p.reload();
		if (await p.getByText(/Ведущий убрал вас из лобби/).first().waitFor({ timeout: 6000 }).then(() => false, () => true)) working.push(p);
	}
	assert.equal(working.length, 1, "Exactly one operator keeps the controls");
	const numbers = await player.locator(".cell[data-number]").evaluateAll((cells) => cells.map((c) => Number(c.dataset.number)));
	await working[0].getByRole("button", { name: String(numbers[0]), exact: true }).click();
	await player.locator("#gameDrawnList").getByText(String(numbers[0]), { exact: true }).first().waitFor();
	console.log("PASS two operators work by links of their own; a withdrawn one loses the controls and cannot return");

	// The scene survives a lobby that was replaced: OBS still has the one address.
	const firstCode = state.code;
	await command("stop");
	assert.equal((await folders()).length, 1);
	assert.equal(state.past.count, 1);
	assert.ok(state.past.bytes > 0);
	await command("start", "local");
	await until(() => state.running && state.localReady && state.online && state.code !== firstCode, "the second lobby");
	await frame.getByText(state.code.slice(0, 4)).first().waitFor({ timeout: 20000 });
	console.log("PASS one OBS address shows the rehearsal, the next lobby and the one after it, and is empty between them");

	// ---- «Поле чудес» from the same installer: the test players sit down, spin and name the word ----
	await command("stop");
	await command("select", "wheel-show");
	await command("install");
	await command("start", "local", { rehearsal: true });
	await until(() => state.running && state.localReady, "the rehearsal of the wheel");
	const desk = await page(await linkFor("local_owner"));
	await desk.getByRole("button", { name: "Посадить случайных" }).click();
	await desk.getByRole("button", { name: "Взять готовое" }).click();
	await desk.waitForFunction(() => document.querySelector(".field input")?.value.length > 1 && document.querySelectorAll(".pick option[value='']:not(:checked)").length === 3);
	const secret = await desk.locator(".field input").inputValue();
	const aide = await page(await linkFor("admin"));
	await aide.getByRole("heading", { name: "Тур 1" }).waitFor();
	assert.equal(await aide.locator(".field input").count(), 0);
	await desk.getByRole("button", { name: "Начать раунд" }).click();
	await frame.locator(".board .tile.closed").first().waitFor({ timeout: 20000 });
	assert.ok(!(await aide.content()).toUpperCase().includes(secret.toUpperCase()), "An operator must not see the word");
	await frame.locator(".board .tile.opened, .seat.out").first().waitFor({ timeout: 90000 });
	await desk.getByRole("button", { name: "Открыть слово и закончить" }).click();
	await desk.getByRole("alertdialog").getByRole("button", { name: "Открыть слово" }).click();
	await frame.locator(".board .tile.closed").first().waitFor({ state: "detached" });
	await command("stop");
	assert.equal((await folders()).length, 2, "The rehearsal left its folder");
	// ---- the poker from the same installer: the test players sit at the table and play hand after hand ----
	await command("select", "poker-table");
	await command("install");
	await command("start", "local", { rehearsal: true });
	await until(() => state.running && state.localReady, "the rehearsal of the poker");
	const table = await page(await linkFor("local_owner"), { width: 1440, height: 900 });
	await table.locator("#rail").getByRole("button", { name: "Начать турнир" }).click();
	await frame.locator(".stage .cards .card").first().waitFor({ timeout: 20000 });
	assert.equal(await frame.locator(".stage .chair .cards .card[data-suit]").count(), 0, "The scene shows nobody's cards by itself");
	await until(async () => (await table.locator("#rail .log li", { hasText: "Раздача 1" }).count()) > 0, "the first hand of the test players", 90000);
	await command("stop");
	assert.equal((await folders()).length, 2, "The rehearsal of the poker left its folder");
	await command("select", "lotomal");
	await command("start", "local");
	await until(() => state.running && state.localReady && state.online, "Lotomal again");
	console.log("PASS «Поле чудес» and the poker from the installer: test players play, nobody sees what is hidden, the same OBS address shows both");

	// ---- closed lobbies ----
	await command("clear-rooms");
	assert.equal(state.past.count, 0);
	assert.equal((await folders()).length, 1, "The running lobby stays");
	await owner.goto(await linkFor("local_owner"));
	await owner.getByText("1 / 1000").waitFor();
	await command("stop");
	await command("clear-rooms");
	assert.deepEqual(await folders(), []);
	const results = join(root, "results.csv");
	await command("export-results", results).catch((e) => assert.match(e.message, /пока нет/));
	assert.match(await readFile(results, "utf8"), /"Дата";"Игра"/);
	assert.deepEqual(errors, []);
	console.log("PASS closed lobbies are counted and removed on request; the running one is left alone");
} finally {
	await browser?.close().catch(() => {});
	child?.stdin.end();
	const timer = setTimeout(() => child?.kill(), 12000);
	await done?.catch(() => {});
	clearTimeout(timer);
	lines?.close();
	await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
