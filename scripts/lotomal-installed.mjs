import { chromium } from "playwright-core";
import { randomBytes } from "node:crypto";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import {
	mkdtemp,
	readdir,
	readFile,
	writeFile,
	access,
} from "node:fs/promises";
import { resolve, join } from "node:path";
import { createInterface } from "node:readline";
import { freePort } from "../tests/stand.mjs";

const external = process.argv.includes("--external");
const moduleFile = resolve("artifacts/lotomal-0.1.0.showbase");
const root = await mkdtemp(resolve("dist/lotomal-install-"));
execFileSync(
	resolve(
		external
			? "artifacts/Showbase-Alpha-Setup.exe"
			: "artifacts/Showbase-lotomal-lab-Setup.exe",
	),
	["--verify-install"],
	{
		env: { ...process.env, SHOWBASE_INSTALL_TEST_ROOT: root },
		timeout: 60000,
		windowsHide: true,
	},
);
const scope = external ? root : join(root, "lotomal-lab");
const dirs = await readdir(scope, { withFileTypes: true });
const build = dirs.find(
	(d) => d.isDirectory() && /^\d+\.\d+\.\d+-/.test(d.name),
);
assert.ok(build);
const runtime = join(scope, build.name, "runtime");
const child = spawn(join(runtime, "node.exe"), ["supervisor.mjs"], {
	cwd: runtime,
	windowsHide: true,
	env: {
		...process.env,
		SHOWBASE_PROFILE: join(root, "profile"),
		SHOWBASE_PLATFORM_PORT: String(await freePort()),
	},
	stdio: ["pipe", "pipe", "ignore"],
});
const done = once(child, "exit"),
	lines = createInterface({ input: child.stdout });
let next, state, error, link;
lines.on("line", (line) => {
	const msg = JSON.parse(line);
	if (msg.type === "link") link = msg.url;
	if (msg.type === "state") state = msg;
	if (msg.type === "error") error = msg.message;
	if (msg.type === "done") next?.();
});
async function command(cmd, value) {
	error = undefined;
	await new Promise((ok, fail) => {
		const timer = setTimeout(() => fail(Error("Timed out: " + cmd)), 20000);
		next = () => {
			clearTimeout(timer);
			ok();
		};
		child.stdin.write(
			JSON.stringify(cmd === "link" ? { cmd, role: value } : { cmd, value }) +
				"\n",
		);
	});
	if (error) throw Error(error);
}
try {
	await command("select", "lotomal");
	assert.equal(state.gameId, "lotomal");
	if (external) {
		await assert.rejects(
			access(join(runtime, "packages", "lotomal", "index.js")),
		);
		await assert.rejects(command("install"), /файл/);
		const wrong = join(root, "altered.showbase"),
			bytes = await readFile(moduleFile);
		bytes[bytes.length - 1] ^= 1;
		await writeFile(wrong, bytes);
		await assert.rejects(command("install", wrong), /целостност/);
		assert.equal(state.installed, false);
	}
	await command("install", external ? moduleFile : undefined);
	assert.equal(state.installed, true);
	await command("guests", false);
	await command("start");
	assert.ok(
		state.online &&
			state.running &&
			state.localReady &&
			!state.publicPilot &&
			!state.guestOpen,
	);
	let code = state.code;
	if (external) {
		const password = randomBytes(12).toString("hex");
		await command("room-password", password);
		assert.ok(state.hasRoomPassword);
		const browser = await chromium.launch({ channel: "chrome" });
		try {
			const player = await browser.newPage();
			const address = "http://127.0.0.1:" + state.port + "/?room=" + code;
			await player.goto(address);
			await player.locator("#nick").fill("Player");
			await player.locator("#rememberProfile").check();
			await player.locator("#guestPassword").fill("incorrect");
			await player.locator("#enter").click();
			await player.locator("#entry:not([hidden]) #enter:enabled").waitFor();
			assert.equal(await player.locator("#game table").count(), 0);
			await player.locator("#guestPassword").fill(password);
			await player.locator("#enter").click();
			await player.locator("#game h1").waitFor();
			await command("link", "local_owner");
			const owner = await browser.newPage();
			await owner.goto(link);
			await owner.locator("#nick").fill("Owner");
			await owner.locator("#enter").click();
			await owner
				.getByRole("button", { name: "Начать раунд", exact: true })
				.click();
			const cells = player.getByRole("table").getByRole("button");
			await cells.first().waitFor();
			for (const number of await cells.allTextContents()) {
				const expected = await player.locator("#revision").textContent();
				await owner.waitForFunction(
					(rev) => document.querySelector("#revision")?.textContent === rev,
					expected,
				);
				// The manual operator stays below the normal per-participant command rate.
				await new Promise((resolve) => setTimeout(resolve, 160));
				await owner.getByRole("spinbutton").fill(number);
				await owner.getByRole("button", { name: "Объявить номер" }).click();
				await player
					.getByRole("table")
					.getByRole("button", { name: number, exact: true })
					.click();
				await player
					.getByRole("table")
					.getByRole("button", { name: number + " ✓", exact: true })
					.waitFor();
			}
			await owner
				.getByRole("heading", { name: "Последние завершённые раунды" })
				.waitFor();
			await owner
				.getByRole("heading", { name: "Победитель: Player" })
				.waitFor();
			await command("stop");
			await command("recover");
			assert.ok(state.hasRoomPassword && state.code === code);
			await player.reload();
			await player
				.getByRole("heading", { name: "Победитель: Player" })
				.waitFor();
			await command("stop");
			await command("start");
			assert.notEqual(state.code, code);
			code = state.code;
			await command("room-password", password);
			await player.goto("http://127.0.0.1:" + state.port + "/?room=" + code);
			await player.locator("#nick").fill("Player");
			assert.ok(await player.locator("#rememberProfile").isChecked());
			await player.locator("#guestPassword").fill(password);
			await player.locator("#enter").click();
			await player.locator("#game h1").waitFor();
			await command("link", "local_owner");
			await owner.goto(link);
			await owner.locator("#nick").fill("Owner");
			await owner.locator("#enter").click();
			await owner
				.getByRole("button", { name: "Начать раунд", exact: true })
				.click();
			await player.locator("table").waitFor();
			await command("stop");
			const exportFile = join(root, "results.jsonl");
			await command("export-results", exportFile);
			const rows = (await readFile(exportFile, "utf8"))
				.trim()
				.split("\n")
				.map((s) => JSON.parse(s));
			assert.equal(rows.filter((r) => r.type === "round").length, 1);
			assert.deepEqual(
				rows.filter((r) => r.linked),
				[
					{
						type: "player",
						name: "Player",
						linked: true,
						played: 2,
						won: 1,
						points: 100,
					},
				],
			);
			await command("recover");
			console.log(
				"PASS cross-room archive: same opt-in profile, two games played, one win, 100 points",
			);
			console.log(
				"PASS installed ordinary Host: incorrect/correct shared password, manual 15-number round, winner, archive and restart",
			);
		} finally {
			await browser.close();
		}
	}
	await command("stop");
	await command("recover");
	assert.equal(state.code, code);
	await command("stop");
	await command("remove");
	assert.equal(state.installed, false);
	await command("install", external ? moduleFile : undefined);
	await command("recover");
	assert.equal(state.code, code);
	await command("stop");
	await command("remove");
	await assert.rejects(command("public-pilot", true), /локальн/);
	console.log(
		"PASS installed package: select, verified install, private room, stop, recover, uninstall, reinstall, same room, public mode disabled",
	);
	console.log(join(scope, build.name, "ShowbaseHost.exe"));
} finally {
	child.stdin.end();
	const timer = setTimeout(() => child.kill(), 12000);
	try {
		assert.equal((await done)[0], 0);
	} finally {
		clearTimeout(timer);
		lines.close();
	}
}
