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
const entry = (name = key) => {
	const { status, stdout } = run("reg.exe", ["query", `HKCU\\${name}`]);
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
	const autostart = (path) => assert.equal(run("reg.exe", ["add", `HKCU\\${key}-run`, "/v", "ShowbaseHost", "/d", `"${path}"`, "/f"]).status, 0);
	autostart(join(folder, "ShowbaseHost.exe"));
	mkdirSync(join(root, "0.9.0-0123456789ABCDEF", "runtime"), { recursive: true });
	assert.equal(run(join(folder, "Uninstall.exe"), ["--all"]).status, 2);
	assert.ok(existsSync(folder));
	await remove(folder);
	// Earlier versions go too; what somebody else has put there stays, and so do the rooms and packs.
	assert.deepEqual(readdirSync(root), ["my notes"]);
	assert.ok(existsSync(join(profile, "host.json")));
	assert.equal(entry(`${key}-run`)?.ShowbaseHost, undefined, "Windows would still start the removed program");
	folder = install();
	autostart("C:\\Other\\ShowbaseHost.exe");
	const rooms = join(work, "disk", "ShowbaseData");
	mkdirSync(rooms, { recursive: true });
	writeFileSync(join(profile, "host.json"), JSON.stringify({ data: rooms }));
	// A build for tests keeps its profile inside this one.
	const other = join(profile, "lotomal-lab");
	mkdirSync(join(profile, "data"));
	mkdirSync(other);
	writeFileSync(join(other, "host.json"), "{}");
	await remove(folder, "--data");
	for (let i = 0; i < 40 && readdirSync(profile).length > 1; i++) await sleep(250);
	assert.deepEqual(readdirSync(profile), ["lotomal-lab"], "The data of this build goes, that of another stays");
	rmSync(other, { recursive: true });
	folder = install();
	await remove(folder, "--data");
	for (let i = 0; i < 40 && existsSync(profile); i++) await sleep(250);
	assert.equal(existsSync(profile), false, "The data was to be removed as well");
	assert.ok(existsSync(rooms), "A folder that the person has chosen is theirs");
	assert.ok(entry(`${key}-run`)?.ShowbaseHost, "The autostart of another folder is not ours");
	console.log("PASS Windows lists the program; removing it leaves the data and foreign files, and takes the data when asked");
} finally {
	for (const name of [key, `${key}-run`]) run("reg.exe", ["delete", `HKCU\\${name}`, "/f"]);
	rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
