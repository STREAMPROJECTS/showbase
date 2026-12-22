import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";

const releaseVersion = JSON.parse(readFileSync("package.json", "utf8")).version;
const installer = resolve("artifacts/Showbase-Alpha-Setup.exe");
const root = mkdtempSync(resolve("dist", "desktop-repair-"));
function install() {
	const child = spawnSync(installer, ["--verify-install"], {
		env: { ...process.env, SHOWBASE_INSTALL_TEST_ROOT: root },
		windowsHide: true,
	});
	assert.ifError(child.error);
	assert.equal(child.status, 0, "Installer must complete successfully");
}
const hash = (path) =>
	createHash("sha256").update(readFileSync(path)).digest("hex");
install();
const version = join(
	root,
	readdirSync(root).find((file) => file.startsWith(`${releaseVersion}-`)),
);
const node = join(version, "runtime", "node.exe");
const js = join(version, "runtime", "supervisor.mjs");
const nodeHash = hash(node),
	scriptHash = hash(js);
const marker = join(version, "runtime", "user-created-marker");
writeFileSync(marker, "keep");
renameSync(node, join(root, "original-node.exe"));
const damaged = readFileSync(js);
damaged[0] ^= 1;
writeFileSync(js, damaged);
// Earlier versions, oldest first, and folders that only look like one.
const earlier = ["0.5.0", "0.6.0", "0.7.0", "0.8.0"].map((n) => `${n}-${"0123456789ABCDEF"}`);
const foreign = ["0.4.0", "0.4.0-old", "my notes"];
for (const name of [...foreign, ...earlier]) {
	mkdirSync(join(root, name, "runtime"), { recursive: true });
	writeFileSync(join(root, name, "runtime", "kept.txt"), name);
	await new Promise((ok) => setTimeout(ok, 30));
}
install();
assert.deepEqual(
	readdirSync(root).filter((name) => name !== ".install.lock").sort(),
	[...foreign, ...earlier.slice(-2), basename(version), "original-node.exe"].sort(),
	"The new version, the two before it and everything foreign stay",
);
for (const name of [...foreign, ...earlier.slice(-2)]) assert.equal(readFileSync(join(root, name, "runtime", "kept.txt"), "utf8"), name);
assert.equal(hash(node), nodeHash);
assert.equal(hash(js), scriptHash);
assert.equal(readFileSync(marker, "utf8"), "keep");
assert.equal(hash(join(version, "Showbase-Alpha-Setup.exe")), hash(installer));
console.log(
	"PASS reinstallation restored missing Node and same-length corrupt supervisor, preserved an unrelated file, cached the exact installer and removed all but the two versions before it",
);
console.log(join(version, "ShowbaseHost.exe"));
