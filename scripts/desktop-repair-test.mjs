import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	mkdtempSync,
	readFileSync,
	readdirSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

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
install();
assert.equal(hash(node), nodeHash);
assert.equal(hash(js), scriptHash);
assert.equal(readFileSync(marker, "utf8"), "keep");
assert.equal(hash(join(version, "Showbase-Alpha-Setup.exe")), hash(installer));
console.log(
	"PASS reinstallation restored missing Node and same-length corrupt supervisor, preserved an unrelated file, and cached the exact installer",
);
console.log(join(version, "ShowbaseHost.exe"));
