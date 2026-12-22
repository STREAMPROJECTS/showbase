// The organizer's side of a live evening: the installed program of a published release on this computer opens three
// lobbies on the public site and its public server and plays them with whoever comes. Nothing is a stand-in here but
// the account window: the registration of the three lobbies is given to a page where the owner is signed in.
// Usage: node tests/live/room.mjs <runtime folder> <work folder> <guests to wait for> [--crash]
// It writes register.json (what the signed-in page registers) and rooms.json (the links of the guests) into the work folder.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { chromium } from "playwright-core";
import { freePort, sleep } from "../stand.mjs";
import { order, pack, quiet, words } from "./evening.mjs";

const [folder, work, wanted = "3"] = process.argv.slice(2);
const runtime = resolve(folder);
const guests = Number(wanted), crash = process.argv.includes("--crash");
// A rehearsal of this script itself: the same evening inside this computer, without the site.
const local = process.argv.includes("--local");
const only = process.env.SHOWBASE_LIVE_ONLY?.split(",");
const games = order.filter((id) => !only || only.includes(id));
rmSync(join(work, "rooms.json"), { force: true });
mkdirSync(work, { recursive: true });
const began = Date.now();
const say = (text) => console.log(`${String(Math.round((Date.now() - began) / 1000)).padStart(4)} s  ${quiet(text)}`);
const report = [];
const note = (text) => { report.push(text); say(text); };

/** One running program with a profile of its own. */
class Program {
	constructor(id) { this.id = id; }
	async open() {
		const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(SUPABASE|GH_|VERCEL|CLOUDFLARE|TWITCH|SHOWBASE)/.test(key)));
		this.child = spawn(join(runtime, "node.exe"), ["supervisor.mjs"], {
			cwd: runtime, windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
			env: { ...env, SHOWBASE_PROFILE: resolve(work, `profile-${this.id}`), SHOWBASE_PLATFORM_PORT: String(await freePort()) },
		});
		this.done = once(this.child, "exit");
		createInterface({ input: this.child.stdout }).on("line", (line) => {
			const msg = JSON.parse(line);
			if (msg.type === "link") this.link = msg.url;
			if (msg.type === "state") this.state = msg;
			if (msg.type === "error") { this.error = msg.message; this.told = msg.message; }
			if (msg.type === "round") this.rounds = (this.rounds ?? 0) + 1;
			if (msg.type === "done") this.next?.();
		});
		await this.command("select", this.id);
		if (!this.state.installed) await this.command("install");
		await this.command("listed", false);
		await this.command("start", local ? "local" : "public");
		await this.until(() => this.state.localReady && this.state.code && (local || this.state.pairingId), "the local lobby");
	}
	async command(cmd, value, extra = {}) {
		this.error = undefined;
		await new Promise((ok, fail) => {
			const timer = setTimeout(() => fail(Error(`${this.id}: no answer to ${cmd}`)), 45000);
			this.next = () => { clearTimeout(timer); ok(); };
			this.child.stdin.write(`${JSON.stringify({ cmd, ...(value === undefined ? {} : { value }), ...extra })}\n`);
		});
		if (this.error) throw Error(`${this.id}: ${this.error}`);
	}
	async until(check, what, ms = 60000) {
		for (const end = Date.now() + ms; !(await check()); await sleep(150))
			if (Date.now() > end) throw Error(`${this.id}: waited for ${what}`);
	}
	async invite(role) {
		this.link = undefined;
		await this.command("link", undefined, { role, open: false });
		assert.ok(this.link, `${this.id}: no link for ${role}`);
		return this.link;
	}
	here() { return this.state.participants; }
	/** How everybody plays, as the organizer's own screen tells it. */
	lines() {
		return this.here().map((guest) => `${guest.name}: ${guest.path ?? "?"}${guest.rtt ? ` ${guest.rtt} ms` : ""}${guest.drops ? `, drops ${guest.drops}` : ""}`).join("; ");
	}
	async close() {
		if (this.child.exitCode !== null) return;
		this.child.stdin.end();
		const timer = setTimeout(() => this.child.kill(), 15000);
		await this.done;
		clearTimeout(timer);
	}
}

const programs = new Map(games.map((id) => [id, new Program(id)]));
const browser = await chromium.launch({ channel: "chrome", args: ["--autoplay-policy=no-user-gesture-required"] });
const errors = [];
async function page(url, viewport = { width: 1280, height: 800 }) {
	const one = await (await browser.newContext({ viewport })).newPage();
	one.setDefaultTimeout(20000);
	one.on("pageerror", (error) => errors.push(quiet(error.message)));
	await one.goto(url, { waitUntil: "domcontentloaded" });
	return one;
}
const button = (on, text) => on.getByRole("button", { name: text, exact: true }).filter({ visible: true }).first();
const phase = (on) => on.evaluate(() => document.body.dataset.phase);
async function gather(program, count = guests, ms = 15 * 60000) {
	const end = Date.now() + ms;
	while (program.here().length < count && Date.now() < end) await sleep(500);
	const list = program.here();
	note(`${program.id}: ${list.length} guests of ${count} — ${program.lines()}`);
	assert.ok(list.length >= Math.min(2, count), `${program.id}: nobody came`);
	return list;
}
/** The program of the lobby falls in the middle of a round: it comes back by itself with everything. */
async function fall(program, scene) {
	const { execFileSync } = await import("node:child_process");
	const rows = JSON.parse(execFileSync("powershell", ["-NoProfile", "-Command",
		`@(Get-CimInstance Win32_Process -Filter "ParentProcessId=${program.child.pid}" | Where-Object { $_.CommandLine -like '*host-cli*' } | Select-Object -ExpandProperty ProcessId) | ConvertTo-Json -Compress`], { encoding: "utf8" }) || "[]");
	const [pid] = [rows].flat();
	assert.ok(pid, "The process of the lobby was not found");
	const before = program.here().length, from = Date.now();
	// Whatever happens to the program, the stream shows no word about the network.
	const seen = new Set();
	const watch = setInterval(() => void scene?.evaluate(() => document.body.innerText).then((text) => {
		const words = text.match(/Связь с ведущим|Подключаемся|Соединение|не в сети/);
		if (words) seen.add(words[0]);
	}, () => {}), 200);
	process.kill(pid);
	await program.until(() => program.state.recovering || !program.state.online, "the fall", 10000);
	await program.until(() => program.state.online && program.here().length >= before, "everybody after the fall", 90000).finally(() => clearInterval(watch));
	assert.deepEqual([...seen], [], "The stream was told about the network");
	note(`${program.id}: the program of the lobby fell; everybody was back in ${((Date.now() - from) / 1000).toFixed(1)} s — ${program.lines()}`);
}

const play = {
	async "wheel-show"(program) {
		const owner = await page(await program.invite("local_owner"), { width: 1440, height: 900 });
		const scene = await page(await program.invite("local_overlay"), { width: 1920, height: 1080 });
		await gather(program);
		for (const [n, { word, hint }] of words.entries()) {
			const last = n === words.length - 1;
			if (last) await button(owner, "Суперигра").click();
			for (let seat = 0; seat < (last ? 1 : Math.min(3, program.here().length)); seat++) {
				const pick = owner.locator(".pick select").nth(seat);
				// Every round another three sit down.
				const free = await pick.locator("option[value^='id:']").evaluateAll((all) => all.map((option) => option.value));
				const chosen = await owner.locator(".pick select").evaluateAll((all) => all.map((one) => one.value));
				const next = [...free.slice(n * 2 % free.length), ...free].find((value) => !chosen.includes(value));
				if (next) await pick.selectOption(next);
				await sleep(400);
			}
			await owner.getByLabel("Загаданное слово или фраза").fill(word);
			await owner.getByLabel("Задание, которое видят все").fill(hint);
			await button(owner, "Начать раунд").click();
			const from = Date.now();
			if (crash && n === 0) {
				await sleep(15000);
				await fall(program, scene);
			}
			while ((await phase(owner)) !== "done") {
				if (Date.now() - from > 5 * 60000) {
					note(`wheel-show: round ${n + 1} was still on after five minutes, the organizer opens the word`);
					await button(owner, "Открыть слово и закончить").click();
					await button(owner.getByRole("alertdialog"), "Открыть слово").click();
				}
				await sleep(500);
			}
			const board = (await scene.locator(".board .tile").allTextContents()).join("");
			assert.equal(board, word.toUpperCase(), "The scene shows the word");
			note(`wheel-show: round ${n + 1} is over in ${Math.round((Date.now() - from) / 1000)} s: ${await owner.locator("#line").innerText().catch(() => "")} — ${program.lines()}`);
			await sleep(2000);
			if (!last) await button(owner, "Следующий раунд").click();
			await sleep(1000);
		}
	},
	async lotomal(program) {
		const owner = await page(await program.invite("local_owner"));
		const operator = await page(await program.invite("admin"));
		const scene = await page(await program.invite("local_overlay"), { width: 1920, height: 1080 });
		await gather(program);
		for (let round = 1; round <= 2; round++) {
			const start = owner.locator("#startLobbyGameBtn");
			if (!(await start.isVisible())) await owner.locator("#gameScreen .back-btn").first().click();
			await start.click();
			await operator.locator("body[data-status=playing]").waitFor();
			const bag = Array.from({ length: 90 }, (_, n) => n + 1).sort(() => Math.random() - 0.5);
			const from = Date.now(), title = operator.locator("#playersPanelTitle");
			let drawn = 0;
			for (const number of bag) {
				if (/ЛОТО/.test(await title.innerText())) break;
				await operator.locator("#numberInput").fill(String(number));
				await operator.locator("#numberInput").press("Enter");
				drawn++;
				if (crash && round === 2 && drawn === 20) await fall(program, scene);
				await sleep(1100);
			}
			for (const end = Date.now() + 20000; !/ЛОТО/.test(await title.innerText()) && Date.now() < end; ) await sleep(300);
			assert.match(await title.innerText(), /ЛОТО/, "Somebody has covered the whole card");
			await scene.locator("#winnerName").waitFor();
			note(`lotomal: round ${round}, ${drawn} barrels in ${Math.round((Date.now() - from) / 1000)} s: ${await title.innerText()} — ${program.lines()}`);
			await sleep(9000);
		}
	},
	async "quiz-board"(program) {
		const owner = await page(await program.invite("local_owner"), { width: 1440, height: 900 });
		await owner.locator('input[type=file][accept=".siq"]').setInputFiles({ name: "live.siq", mimeType: "application/octet-stream", buffer: pack });
		await owner.locator(".storage-card", { hasText: "Живая комната" }).getByText("Выбран").waitFor();
		await gather(program);
		const from = Date.now();
		await button(owner, "Начать игру").click();
		await owner.waitForURL(/\/quiz\/\?room=/, { waitUntil: "commit", timeout: 60000 });
		let judged = 0, fell = false, again = false, pressed = 0;
		const ended = () => owner.getByText("Игра окончена").filter({ visible: true }).first().isVisible();
		const said = () => owner.evaluate(() => document.body.innerText);
		while (!(await ended())) {
			if (Date.now() - from > 9 * 60000) throw Error(`quiz-board: not over in nine minutes; ${judged} answers judged; the screen says: ${quiet(await said()).slice(0, 400)}`);
			const yes = owner.locator("button.validationButton.acceptButton").filter({ visible: true }).first();
			if (await yes.isVisible()) {
				// Every third answer is wrong.
				const no = owner.locator("button.validationButton:not(.acceptButton)").filter({ visible: true }).first();
				const pick = judged % 3 === 2 && (await no.isVisible()) ? no : yes;
				if (await pick.evaluate((e) => { e.click(); return true; }).catch(() => false)) judged++;
				await sleep(700);
				if (crash && judged === 2 && !fell) {
					fell = true;
					await fall(program);
				}
			}
			// The original engine keeps a game in memory only: after a fall the organizer starts it anew.
			if (fell && !again && (await button(owner, "Начать игру").isVisible())) {
				again = true;
				judged = 0;
				await button(owner, "Начать игру").click();
				say("quiz-board: started anew after the fall");
			}
			for (const text of ["Готов к игре", "Дальше"]) {
				const one = button(owner, text);
				if (await one.isEnabled({ timeout: 300 }).catch(() => false)) await one.click({ timeout: 800 }).then(() => pressed++, () => {});
			}
			await sleep(900);
		}
		assert.ok(judged >= 3, `Only ${judged} answers were judged`);
		note(`quiz-board: over in ${Math.round((Date.now() - from) / 1000)} s, ${judged} answers judged, «Дальше» ${pressed} times: ${quiet(await said()).match(/Игра окончена.{0,160}/)?.[0] ?? ""} — ${program.lines()}`);
	},
};

let failed;
try {
	for (const program of programs.values()) await program.open();
	writeFileSync(join(work, "register.json"), JSON.stringify([...programs.values()].map(({ state }) => ({ code: state.code, device: state.pairingId }))));
	say("REGISTER: three lobbies wait for the signed-in page");
	for (const program of programs.values()) await program.until(() => program.state.online, "the registration", 10 * 60000);
	const rooms = {};
	for (const [id, program] of programs) rooms[id] = await program.invite("player");
	writeFileSync(join(work, "rooms.json"), JSON.stringify(rooms));
	say("OPEN: the lobbies are on the public server");
	for (const [id, program] of programs) {
		await play[id](program);
		for (const guest of [...program.here()]) await program.command("kick", guest.id).catch((error) => say(`could not let a guest go: ${error.message}`));
		// A phone far away comes back once more to hear that it was let go: a lobby closed sooner leaves it waiting.
		await sleep(8000);
		await program.command("stop");
	}
	assert.deepEqual(errors, [], "Errors of the organizer's pages");
	for (const program of programs.values()) assert.equal(program.told, undefined, "The program reported a failure");
} catch (error) {
	failed = error;
	let n = 0;
	for (const context of browser.contexts()) for (const one of context.pages()) await one.screenshot({ path: join(work, `failed-${n++}.png`) }).catch(() => {});
} finally {
	await browser.close();
	await Promise.all([...programs.values()].map((program) => program.child && program.close()));
}
if (failed) {
	say(`FAIL ${failed.stack}`);
	process.exitCode = 1;
} else say("PASS the evening: every game was played to its end");
