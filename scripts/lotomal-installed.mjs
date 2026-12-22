// Installed Host check for the original Lotomal bundled with Showbase.
// Usage: node scripts/lotomal-installed.mjs [--installer artifacts/Showbase-Alpha-Setup.exe]
// Installs the Host into a temporary folder, replaces files of the 0.1 module, plays a local round in Chrome,
// checks that a stopped lobby is never resumed, removes and reinstalls the module.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { userInfo } from "node:os";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { chromium } from "playwright-core";
import { freePort } from "../tests/stand.mjs";

const option = (name) => {
	const at = process.argv.indexOf(name);
	return at > 0 ? process.argv[at + 1] : undefined;
};
const installer = resolve(option("--installer") ?? "artifacts/Showbase-Alpha-Setup.exe");
const root = await mkdtemp(resolve(process.env.SHOWBASE_INSTALL_TEST_TEMP || "dist", "lotomal-install-"));

execFileSync(installer, ["--verify-install"], { env: { ...process.env, SHOWBASE_INSTALL_TEST_ROOT: root }, timeout: 60000, windowsHide: true });
const build = (await readdir(root, { withFileTypes: true })).find((d) => d.isDirectory() && /^\d+\.\d+\.\d+-/.test(d.name));
assert.ok(build, "Installer did not unpack a build");
const runtime = join(root, build.name, "runtime");
const game = JSON.parse(await readFile(join(runtime, "packages/manifest.json"), "utf8")).find((row) => row.id === "lotomal");
assert.ok(game && !game.externalPackage, "Lotomal must ship inside the Host");
assert.ok(game.files.some((f) => f.name === "rules/game.js") && game.files.some((f) => f.name === "showbase.mjs"));
assert.ok(existsSync(join(runtime, "node_modules/pngjs/package.json")), "pngjs is missing from the runtime");
const modulePath = join(runtime, "dist/games/lotomal");

// A Host updated from 0.4.x may still hold the files of the earlier Lotomal port.
await mkdir(modulePath, { recursive: true });
for (const name of game.legacyFiles) await writeFile(join(modulePath, name), "// Lotomal 0.1\n");

let next, state, error, link, told, child, done, lines;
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
		if (msg.type === "report") told = msg.text;
		if (msg.type === "state") state = msg;
		if (msg.type === "error") error = msg.message;
		if (msg.type === "done") next?.();
	});
}
async function command(cmd, value, extra = {}) {
	error = undefined;
	await new Promise((ok, fail) => {
		const timer = setTimeout(() => fail(Error("Timed out: " + cmd)), 30000);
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
		if (Date.now() > deadline) throw Error("Timed out waiting for " + what);
		await new Promise((ok) => setTimeout(ok, 100));
	}
}
async function linkFor(role) {
	link = undefined;
	await command("link", undefined, { role, open: false });
	assert.ok(link, "No link for " + role);
	return link;
}

let browser;
try {
	await open();
	await command("select", "lotomal");
	assert.equal(state.installed, false);
	await command("install");
	assert.equal(state.installed, true);
	assert.equal(state.version, game.version);
	for (const name of game.legacyFiles) assert.equal(existsSync(join(modulePath, name)), false, "Old module file left: " + name);

	// One way to play, with nothing to choose or agree to.
	assert.equal(state.mode, "prefer-direct");
	assert.equal(state.modeChosen, true);
	await command("start", "local");
	await until(() => state.running && state.localReady && state.online, "the local lobby");
	const firstCode = state.code;
	browser = await chromium.launch({ channel: "chrome" });
	const errors = [];
	const sockets = new Map();
	const page = async (url, phone = false) => {
		const ctx = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 800 } });
		const p = await ctx.newPage();
		p.on("pageerror", (e) => errors.push(e.message));
		sockets.set(p, []);
		p.on("websocket", (ws) => sockets.get(p).push(ws));
		await p.goto(url);
		return p;
	};
	const owner = await page(await linkFor("local_owner"));
	await owner.getByRole("button", { name: "Начать игру" }).waitFor();
	const player = await page(await linkFor("player"), true);
	await player.getByText("Ждём начала игры").waitFor();
	await owner.getByText("2 / 1000").waitFor();
	const operator = await page(await linkFor("admin"));
	await operator.getByText("Панель ведущего").waitFor();
	// «Готовность к эфиру» and the list of players in the client say the same as the pages.
	const ready = (id) => state.readiness?.items.find((item) => item.id === id)?.status;
	assert.equal(ready("scene"), "info");
	await until(() => ready("screen") === "ok" && ready("players") === "ok", "the readiness of the lobby");
	assert.equal(ready("site"), "info", "A lobby on this computer asks nothing of the internet");
	await until(() => state.participants.some((guest) => guest.role === "player" && guest.path === "direct" && guest.rtt > 0), "the player's line");
	assert.deepEqual(state.waiting, []);
	await command("check");
	await owner.getByRole("button", { name: "Начать игру" }).click();
	await player.getByText("Мой билет").waitFor();
	const [number] = await player.locator(".cell[data-number]").evaluateAll((cells) => cells.map((c) => Number(c.dataset.number)));
	await operator.getByRole("button", { name: String(number), exact: true }).click();
	// The original rules accept a mark only for a number the player has already seen drawn.
	await player.locator("#gameDrawnList").getByText(String(number), { exact: true }).first().waitFor();
	await player.locator(`.cell[data-number="${number}"]`).click();
	await player.getByText("1 / 90").waitFor();
	assert.deepEqual(errors, []);
	const playerSockets = sockets.get(player);
	await until(() => playerSockets.length > 0 && playerSockets.every((ws) => ws.isClosed()), "the player to leave the relay");
	console.log(`PASS installed Host ${build.name}: bundled Lotomal ${game.version} replaced the 0.1 files, original pages played a round over a direct WebRTC channel`);

	// A Host process that dies mid-game comes back on the same lobby; the player keeps the card and the mark.
	const hostPid = Number(execFileSync("powershell.exe", ["-NoProfile", "-Command",
		`(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*host-cli*main.js*' -and $_.ExecutablePath -eq '${join(runtime, "node.exe").replaceAll("'", "''")}' }).ProcessId`],
		{ encoding: "utf8", windowsHide: true }).trim());
	assert.ok(hostPid > 0, "Host process not found");
	process.kill(hostPid);
	await until(() => !state.online, "the Host exit");
	await until(() => state.running && state.online, "the restarted lobby");
	assert.equal(state.code, firstCode);
	await player.getByText("Мой билет").waitFor();
	await player.locator(`.cell[data-number="${number}"].marked, .cell[data-number="${number}"][aria-pressed="true"]`).waitFor();
	await player.reload();
	await player.locator(`.cell[data-number="${number}"].marked, .cell[data-number="${number}"][aria-pressed="true"]`).waitFor();
	await operator.getByRole("button", { name: String(number), exact: true }).waitFor();
	console.log("PASS a crashed Host restarts on the same lobby; the player keeps the card and the mark");

	// «Скопировать отчёт»: the crash is in it, the people, the code and the folders of this computer are not.
	await until(() => state.participants.some((guest) => guest.role === "player"), "the player in the list");
	await command("report");
	assert.match(told, /лобби открыто, игра: lotomal/);
	assert.match(told, /процесс завершился, что: dist\/apps\/host-cli\/main\.js/);
	assert.match(told, /лобби вернулось после сбоя/);
	assert.match(told, /Игроков: 1/);
	for (const secret of [firstCode, `${firstCode.slice(0, 4)} ${firstCode.slice(4)}`, userInfo().username, root]) assert.ok(!told.includes(secret), "The report names somebody or something private");
	console.log("PASS the failure report tells of the crash and of nobody in the lobby");

	// A stopped lobby is gone: the next lobby is new, with a new code and an empty table.
	await command("stop");
	assert.equal(state.running, false);
	assert.equal("recover" in state, false);
	await command("start", "local");
	await until(() => state.running && state.localReady, "the second lobby");
	assert.notEqual(state.code, firstCode);
	await owner.goto(await linkFor("local_owner"));
	await owner.getByText("1 / 1000").waitFor();
	await command("stop");
	console.log("PASS stop closes the lobby; the next start is a new lobby without the previous players");

	await command("remove");
	assert.equal(state.installed, false);
	assert.equal(existsSync(join(modulePath, "rules")), false);
	await command("install");
	assert.equal(state.installed, true);
	console.log("PASS module removal and reinstall from the Host bundle");
} finally {
	await browser?.close().catch(() => {});
	child?.stdin.end();
	const timer = setTimeout(() => child?.kill(), 12000);
	await done?.catch(() => {});
	clearTimeout(timer);
	lines?.close();
	await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
