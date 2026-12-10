// After an update the Host brings back the games the organizer had installed (ADR 0028).
// Usage: node scripts/desktop-restore-test.mjs [<installed program folder, e.g. <root>/0.5.5-ABCDEF0123456789>]
// Without a folder it installs artifacts/Showbase-Alpha-Setup.exe (or --installer <exe>) into a temporary folder.
// A fake earlier version with Lotomal sits next to the program folder for the duration of the test.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { freePort } from "../tests/stand.mjs";

const option = (name) => {
	const at = process.argv.indexOf(name);
	return at > 0 ? process.argv[at + 1] : undefined;
};
let root;
let program;
if (process.argv[2] && !process.argv[2].startsWith("--")) program = resolve(process.argv[2]);
else {
	root = await mkdtemp(resolve(process.env.SHOWBASE_INSTALL_TEST_TEMP || "dist", "restore-install-"));
	execFileSync(resolve(option("--installer") ?? "artifacts/Showbase-Alpha-Setup.exe"), ["--verify-install"], {
		env: { ...process.env, SHOWBASE_INSTALL_TEST_ROOT: root },
		timeout: 60000,
		windowsHide: true,
	});
	const build = (await readdir(root, { withFileTypes: true })).find((d) => d.isDirectory() && /^\d+\.\d+\.\d+-/.test(d.name));
	assert.ok(build, "Installer did not unpack a build");
	program = join(root, build.name);
}
const runtime = join(program, "runtime");
// The test clears the installed game of the program it runs: never the organizer's own installation.
assert.ok(!program.toLowerCase().startsWith(resolve(process.env.LOCALAPPDATA ?? "", "Programs").toLowerCase()), "Run it on a test installation");
const installedGame = join(runtime, "dist", "games", "lotomal");
const earlier = join(dirname(program), "0.5.1-0000000000000000");
assert.notEqual(basename(program), basename(earlier));
await mkdir(join(earlier, "runtime", "dist", "games", "lotomal"), { recursive: true });
await writeFile(join(earlier, "runtime", "dist", "games", "lotomal", "index.html"), "<!doctype html>");

// Starts the supervisor on a profile and returns the first state after it restored games.
async function firstState(hostJson) {
	await rm(installedGame, { recursive: true, force: true });
	const profile = await mkdtemp(resolve("dist", "restore-profile-"));
	if (hostJson) await writeFile(join(profile, "host.json"), JSON.stringify({ data: join(profile, "data"), mode: "protected", listed: false, ...hostJson }));
	const supervisor = spawn(join(runtime, "node.exe"), ["supervisor.mjs"], {
		cwd: runtime,
		env: {
			SystemRoot: process.env.SystemRoot,
			LOCALAPPDATA: process.env.LOCALAPPDATA,
			TEMP: process.env.TEMP,
			TMP: process.env.TMP,
			SHOWBASE_PROFILE: profile,
			SHOWBASE_PLATFORM_PORT: String(await freePort()),
		},
		windowsHide: true,
		stdio: ["pipe", "pipe", "ignore"],
	});
	const exited = once(supervisor, "exit");
	try {
		const state = await new Promise((done, fail) => {
			const timer = setTimeout(() => fail(Error("No state from the supervisor")), 30000);
			createInterface({ input: supervisor.stdout }).on("line", (line) => {
				const event = JSON.parse(line);
				if (event.type === "error") {
					clearTimeout(timer);
					fail(Error(event.message));
				}
				if (event.type === "state") {
					clearTimeout(timer);
					done(event);
				}
			});
		});
		supervisor.stdin.end();
		await exited;
		const saved = JSON.parse((await readFile(join(profile, "host.json"), "utf8")).replace(/^﻿/, ""));
		return { state, saved };
	} finally {
		if (supervisor.exitCode === null) supervisor.kill();
		await rm(profile, { recursive: true, force: true });
	}
}

try {
	// A profile from 0.5.1 or earlier: nothing remembered yet.
	let { state, saved } = await firstState(null);
	assert.equal(state.gameId, "lotomal");
	assert.equal(state.installed, true, "Lotomal from the earlier version came back on a 0.5.1 profile");
	assert.deepEqual(saved.installedGames, ["lotomal"]);
	// A profile written by 0.5.2-0.5.4, which saved an empty list after looking in the wrong folder.
	({ state, saved } = await firstState({ selected: "lotomal", installedGames: [] }));
	assert.equal(state.installed, true, "Lotomal came back on a profile 0.5.4 saved with an empty list");
	assert.equal(saved.installedGamesScan, 2);
	// A game the organizer removed after the rescan stays removed.
	({ state } = await firstState({ selected: "lotomal", installedGames: [], installedGamesScan: 2 }));
	assert.equal(state.installed, false, "A removed game stays removed");
	console.log("PASS games come back after an update from 0.5.1 and from 0.5.2-0.5.4 profiles; a removed game stays removed");
} finally {
	await rm(root ?? earlier, { recursive: true, force: true });
}
