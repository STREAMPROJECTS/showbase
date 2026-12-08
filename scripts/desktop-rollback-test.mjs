// Exercise each installed supervisor and its embedded runtime against one disposable room.
import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { once } from "node:events";
import { readFile, mkdtemp } from "node:fs/promises";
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
let roomId;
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
			...(iteration === 0 ? { SHOWBASE_DIAGNOSTIC_MODULE: "1" } : {}),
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
			const timer = setTimeout(
				() => fail(Error("Supervisor timed out: " + cmd)),
				20000,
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
		await command(iteration === 0 ? "start" : "recover");
		const journal = JSON.parse(
			await readFile(join(profile, "data", "recent-room.json"), "utf8"),
		);
		if (iteration === 0) roomId = journal.id;
		assert.equal(journal.id, roomId);
		const room = join(profile, "data", "rooms", roomId);
		const args = ["scripts/desktop-game-test.mjs", room];
		if (iteration !== 0) args.push("--check-restore");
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
	"PASS previous → candidate → previous installed runtimes recovered the same room and score in Chrome",
);
