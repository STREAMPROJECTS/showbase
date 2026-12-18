// Installed Host check for «Своя игра» (quiz-board) bundled with Showbase.
// Usage: node scripts/quiz-installed.mjs [--installer artifacts/Showbase-Alpha-Setup.exe]
// Installs the Host into a temporary folder, installs the quiz from the Host bundle with the original SIGame
// engine, uploads a .siq pack from the organizer's screen, plays a question in Chrome at the original SIGame
// table (the picture reaches the player, button, answer, the showman's judgement), checks that the pack stays
// for the next lobby and that removing the module keeps the pages of the Host.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { chromium } from "playwright-core";
import { freePort } from "../tests/stand.mjs";
import { zip } from "../dist/tests/fixtures/quiz-zip.js";
import { png } from "../dist/tests/fixtures/quiz-packs.js";

const option = (name) => {
	const at = process.argv.indexOf(name);
	return at > 0 ? process.argv[at + 1] : undefined;
};
const installer = resolve(option("--installer") ?? "artifacts/Showbase-Alpha-Setup.exe");
const root = await mkdtemp(resolve(process.env.SHOWBASE_INSTALL_TEST_TEMP || "dist", "quiz-install-"));

execFileSync(installer, ["--verify-install"], { env: { ...process.env, SHOWBASE_INSTALL_TEST_ROOT: root }, timeout: 60000, windowsHide: true });
const build = (await readdir(root, { withFileTypes: true })).find((d) => d.isDirectory() && /^\d+\.\d+\.\d+-/.test(d.name));
assert.ok(build, "Installer did not unpack a build");
const runtime = join(root, build.name, "runtime");
const game = JSON.parse(await readFile(join(runtime, "packages/manifest.json"), "utf8")).find((row) => row.id === "quiz-board");
assert.ok(game && !game.externalPackage, "«Своя игра» must ship inside the Host");
assert.ok(game.files.some((f) => f.name === "showbase.js") && game.files.some((f) => f.name === "siq.js"));
// The original engine travels with the module as one program, with its license.
assert.ok(game.files.some((f) => f.name === "sigame/sigame-host.exe" && f.bytes > 10_000_000), "The SIGame engine is missing");
assert.ok(game.files.some((f) => f.name === "sigame/LICENSE.txt"));
// Page scripts belong to the Host; the module carries only the settings schema it shares with the organizer's page.
assert.deepEqual(game.files.filter((f) => f.name.startsWith("public/")).map((f) => f.name), ["public/rules.js"], "Page scripts belong to the Host, not the module");
const modulePath = join(runtime, "dist/games/quiz");
const library = join(root, "profile", "data", "library", "quiz-board");

// A small SIGame 5 pack with a picture, as the organizer would pick it on disk.
const pack = zip([
	{
		name: "content.xml",
		data: `<?xml version="1.0" encoding="utf-8"?><package name="Проверка установки" version="5" xmlns="https://github.com/VladimirKhil/SI/blob/master/assets/siq_5.xsd"><info><authors><author>Paracetamol</author></authors></info><rounds><round name="Первый"><themes><theme name="Столицы"><questions><question price="100"><params><param name="question" type="content"><item>Столица Франции?</item><item type="image" isRef="True" placement="screen">флаг.png</item></param></params><right><answer>Париж</answer></right></question><question price="200"><params><param name="question" type="content"><item>Столица Италии?</item></param></params><right><answer>Рим</answer></right></question></questions></theme></themes></round></rounds></package>`,
	},
	{ name: "Images/флаг.png", data: png },
]);

let next, state, error, link, child, done, lines;
async function open() {
	child = spawn(join(runtime, "node.exe"), ["supervisor.mjs"], {
		cwd: runtime,
		windowsHide: true,
		env: { ...process.env, SHOWBASE_PROFILE: join(root, "profile"), SHOWBASE_PLATFORM_PORT: String(await freePort()) },
		stdio: ["pipe", "pipe", "ignore"],
	});
	done = once(child, "exit");
	lines = createInterface({ input: child.stdout });
	lines.on("line", (line) => {
		const msg = JSON.parse(line);
		if (msg.type === "link") link = msg.url;
		if (msg.type === "state") state = msg;
		if (msg.type === "error") error = msg.message;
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
async function until(check, what) {
	for (const deadline = Date.now() + 30000; !check(); ) {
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

let browser;
// SHOWBASE_QUIZ_SHOTS=<folder>: screenshots of the pages when the check fails (they show a room code: keep them local).
let shots = {};
try {
	await open();
	await command("select", "quiz-board");
	assert.equal(state.installed, false);
	await command("install");
	assert.equal(state.installed, true);
	assert.equal(state.version, game.version);
	// One connection mode: players reach this computer directly, with nothing to choose or agree to.
	assert.equal(state.mode, "direct-only");
	assert.equal(state.modeChosen, true);
	await assert.rejects(() => command("mode", "protected"), /напрямую/);
	await command("start", "local");
	await until(() => state.running && state.localReady && state.online, "the local lobby");
	const firstCode = state.code;

	browser = await chromium.launch({ channel: "chrome" });
	const errors = [];
	const page = async (url, phone = false) => {
		const ctx = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 800 } });
		const p = await ctx.newPage();
		p.on("pageerror", (e) => errors.push(e.message));
		await p.goto(url);
		return p;
	};
	const owner = await page(await linkFor("local_owner"));
	shots = { owner };
	await owner.getByRole("button", { name: "Начать игру" }).waitFor();
	const player = await page(await linkFor("player"), true);
	shots.player = player;
	await player.getByText("Ведущий ещё выбирает пак. Игра начнётся здесь сама.").waitFor();
	await owner.getByText("Ждут игры: 1 игрок.", { exact: false }).waitFor();

	const ready = () => state.readiness?.items.find((item) => item.id === "game");
	await until(() => ready()?.status === "fail", "the missing pack in the readiness list");
	// The pack goes from the organizer's screen to this computer only.
	await owner.locator('input[type=file][accept=".siq"]').setInputFiles({ name: "proverka.siq", mimeType: "application/octet-stream", buffer: pack });
	await owner.getByText("Пак «Проверка установки» готов: 2 вопроса.").waitFor();
	assert.ok(existsSync(join(library, "library.sqlite")), "The pack library is not in the profile");
	// In the lobby a fresh pack is chosen at once.
	await owner.locator(".storage-card", { hasText: "Проверка установки" }).getByText("Выбран").waitFor();
	await until(() => ready()?.status === "ok", "the chosen pack in the readiness list");
	assert.match(ready().text, /Проверка установки/);
	await owner.getByRole("button", { name: "Начать игру" }).click();
	// The organizer sits at the original SIGame table as the showman; the player is seated by the room.
	// The table page loads sounds and fonts; the next steps wait for its controls, here only the address counts.
	await owner.waitForURL(/\/quiz\/\?room=/, { waitUntil: "commit", timeout: 60000 });
	for (const p of [player, owner]) await p.getByRole("button", { name: "Готов к игре" }).click({ timeout: 60000 });
	const board = player.getByText("Столицы", { exact: true });
	for (let i = 0; i < 20 && !(await board.isVisible()); i++) {
		const next = owner.getByRole("button", { name: "Дальше" });
		if (await next.isEnabled().catch(() => false)) await next.click().catch(() => {});
		await player.waitForTimeout(1500);
	}
	await player.getByText("100", { exact: true }).first().click();
	// The picture travels to the player over the room connection, only now that it is on screen.
	await player.locator("img[src^='blob:']").first().waitFor({ timeout: 30000 });
	await player.locator("button.can-press").click({ timeout: 30000 });
	// «Устная игра» is the default: the player says the answer on stream, nothing is typed.
	// The showman judges the answer (on a wide screen in the side panel, on a narrow one in a dialog).
	// In the narrow side panel the original client lays «×0.5» and «×2» over «Да»: press «Да» itself.
	await owner.locator("button.validationButton.acceptButton:visible").first().evaluate((button) => button.click());
	await owner.getByText("Игрок: +100").waitFor();
	// Two questions in the pack: the game ends with the original results table.
	await player.getByText("Игра окончена").filter({ visible: true }).first().waitFor({ timeout: 120000 });
	assert.deepEqual(errors, []);
	console.log(`PASS installed Host ${build.name}: «Своя игра» ${game.version} installed from the bundle with the SIGame engine, a .siq pack uploaded on the organizer's screen and a question played at the original table in Chrome`);

	// The next lobby is new, and the uploaded pack is still offered.
	await command("stop");
	await command("start", "local");
	await until(() => state.running && state.localReady, "the second lobby");
	assert.notEqual(state.code, firstCode);
	await owner.goto(await linkFor("local_owner"));
	await owner.locator(".storage-card", { hasText: "Проверка установки" }).waitFor();
	await command("stop");
	console.log("PASS the uploaded pack stays for the next lobby");

	await command("remove");
	assert.equal(state.installed, false);
	assert.equal(existsSync(join(modulePath, "showbase.js")), false);
	assert.ok(existsSync(join(runtime, "dist/apps/web/quiz/host.js")), "Removing the module took the Host's pages");
	assert.ok(existsSync(join(runtime, "games/sigame/web/dist/index.html")), "Removing the module took the SIGame table");
	assert.ok(existsSync(join(library, "library.sqlite")), "Removing the module deleted the organizer's packs");
	await command("install");
	assert.equal(state.installed, true);
	console.log("PASS module removal and reinstall keep the pages and the organizer's packs");
} catch (error) {
	if (process.env.SHOWBASE_QUIZ_SHOTS)
		for (const [name, p] of Object.entries(shots))
			await p.screenshot({ path: join(process.env.SHOWBASE_QUIZ_SHOTS, `quiz-installed-${name}.png`) }).catch(() => {});
	throw error;
} finally {
	await browser?.close().catch(() => {});
	child?.stdin.end();
	const timer = setTimeout(() => child?.kill(), 12000);
	await done?.catch(() => {});
	clearTimeout(timer);
	lines?.close();
	await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
