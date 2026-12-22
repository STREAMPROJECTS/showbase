// Exercise each installed supervisor and its embedded runtime against one disposable room.
import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { freePort } from "../tests/stand.mjs";

const [previousPath, candidatePath] = process.argv.slice(2);
assert.ok(previousPath && candidatePath, "Expected previous and candidate installation directories");
const oldBuild = resolve(previousPath);
const newBuild = resolve(candidatePath);
const profile = await mkdtemp(resolve("dist", "rollback-profile-"));
const execute = promisify(execFile);
// Lobbies are never resumed; each runtime starts its own room on the same profile and storage.
async function newestRoom() {
	const rooms = join(profile, "data", "rooms");
	const dirs = await Promise.all((await readdir(rooms)).map(async (name) => ({ name, time: (await stat(join(rooms, name))).mtimeMs })));
	return join(rooms, dirs.sort((a, b) => b.time - a.time)[0].name);
}
const seen = new Set();
for (const [iteration, install] of [oldBuild, newBuild, oldBuild].entries()) {
	const runtime = join(install, "runtime");
	const supervisor = spawn(join(runtime, "node.exe"), ["supervisor.mjs"], {
		cwd: runtime,
		env: {
			SystemRoot: process.env.SystemRoot,
			LOCALAPPDATA: process.env.LOCALAPPDATA,
			TEMP: process.env.TEMP,
			TMP: process.env.TMP,
			SHOWBASE_PROFILE: profile,
			SHOWBASE_DIAGNOSTIC_MODULE: "1",
			SHOWBASE_PLATFORM_PORT: String(await freePort()),
		},
		windowsHide: true,
		stdio: ["pipe", "pipe", "ignore"],
	});
	const finished = once(supervisor, "exit");
	let wait;
	let lastError;
	const lines = createInterface({ input: supervisor.stdout });
	lines.on("line", (line) => {
		const event = JSON.parse(line);
		if (event.type === "error") lastError = event.message;
		if (event.type === "done" && wait) {
			wait();
			wait = undefined;
		}
	});
	async function command(cmd) {
		lastError = undefined;
		await new Promise((done, fail) => {
			// The program itself gives a lobby 40 seconds on a loaded computer; the test must not give up earlier.
			const timer = setTimeout(
				() => fail(Error("Supervisor timed out: " + cmd)),
				50000,
			);
			wait = () => {
				clearTimeout(timer);
				done();
			};
			supervisor.stdin.write(JSON.stringify({ cmd }) + "\n");
		});
		assert.equal(lastError, undefined, cmd);
	}
	try {
		await command("install");
		await command("start");
		const room = await newestRoom();
		assert.ok(!seen.has(room), `iteration ${iteration} reused a previous room`);
		seen.add(room);
		const args = ["scripts/desktop-game-test.mjs", room];
		const result = await execute(process.execPath, args, {
			windowsHide: true,
			timeout: 55000,
		});
		process.stdout.write(result.stdout);
		await command("stop");
	} finally {
		supervisor.stdin.end();
		const timeout = setTimeout(() => supervisor.kill(), 10000);
		try {
			assert.equal(
				(await finished)[0],
				0,
				"Installed supervisor did not close cleanly",
			);
		} finally {
			clearTimeout(timeout);
			lines.close();
		}
	}
}
console.log(
	"PASS previous → candidate → previous installed runtimes each started and played a new room in Chrome",
);
