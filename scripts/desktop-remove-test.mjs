// The way out: Windows lists the installed program, and Uninstall.exe takes away the program and nothing else.
// node scripts/desktop-remove-test.mjs works in a folder and a registry key of its own.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const version = JSON.parse(readFileSync("package.json", "utf8")).version;
const installer = resolve("artifacts/Showbase-Alpha-Setup.exe");
const work = mkdtempSync(resolve("dist", "desktop-remove-")), root = join(work, "programs"), profile = join(work, "profile");
const key = `Software\\Showbase Test\\${basename(work)}`;
const env = { ...process.env, SHOWBASE_INSTALL_TEST_ROOT: root, SHOWBASE_INSTALL_TEST_KEY: key, SHOWBASE_PROFILE: profile };
const run = (file, args) => {
	const child = spawnSync(file, args, { env, windowsHide: true, encoding: "utf8" });
	assert.ifError(child.error);
	return child;
};
const entry = () => {
	const { status, stdout } = run("reg.exe", ["query", `HKCU\\${key}`]);
	return status ? undefined : Object.fromEntries([...stdout.matchAll(/^ {4}(\w+) {4}REG_\w+ {4}(.*?)\r?$/gm)].map((m) => [m[1], m[2]]));
};
const install = () => {
	assert.equal(run(installer, ["--verify-install"]).status, 0);
	return join(root, readdirSync(root).find((name) => name.startsWith(`${version}-`)));
};
async function remove(folder, ...args) {
	assert.equal(run(join(folder, "Uninstall.exe"), ["--quiet", ...args]).status, 0);
	for (let i = 0; i < 240 && (existsSync(folder) || entry()); i++) await sleep(250);
	assert.equal(existsSync(folder), false, "The program is still there");
	assert.equal(entry(), undefined, "Windows still lists the program");
}
try {
	mkdirSync(profile, { recursive: true });
	writeFileSync(join(profile, "host.json"), "{}");
	let folder = install();
	const listed = entry();
	assert.equal(listed.DisplayName, "Showbase Host");
	assert.equal(listed.DisplayVersion, version);
	assert.equal(listed.DisplayIcon, join(folder, "ShowbaseHost.exe"));
	assert.equal(listed.UninstallString, `"${join(folder, "Uninstall.exe")}"`);
	assert.ok(Number(listed.EstimatedSize) > 100_000, `Size ${listed.EstimatedSize} KB`);
	mkdirSync(join(root, "my notes"));
	mkdirSync(join(root, "0.9.0-0123456789ABCDEF", "runtime"), { recursive: true });
	assert.equal(run(join(folder, "Uninstall.exe"), ["--all"]).status, 2);
	assert.ok(existsSync(folder));
	await remove(folder);
	// Earlier versions go too; what somebody else has put there stays, and so do the rooms and packs.
	assert.deepEqual(readdirSync(root), ["my notes"]);
	assert.ok(existsSync(join(profile, "host.json")));
	folder = install();
	await remove(folder, "--data");
	for (let i = 0; i < 40 && existsSync(profile); i++) await sleep(250);
	assert.equal(existsSync(profile), false, "The data was to be removed as well");
	console.log("PASS Windows lists the program; removing it leaves the data and foreign files, and takes the data when asked");
} finally {
	run("reg.exe", ["delete", `HKCU\\${key}`, "/f"]);
	rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
