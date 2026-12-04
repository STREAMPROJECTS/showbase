import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

// Read both trees without opening the game's database or loading its configuration.
const [originalPath, copyPath = ".showbase/originals/local lotomal"] = process.argv.slice(2);
assert.ok(originalPath, "Usage: node scripts/check-lotomal-copy.mjs <original folder> [copy folder]");
for (const folder of [originalPath, copyPath]) {
	assert.ok((await lstat(folder)).isDirectory(), "Expected a directory, not a link");
}
const original = await realpath(resolve(originalPath));
const copy = await realpath(resolve(copyPath));
function separate(a, b) {
	const rel = relative(a, b);
	return isAbsolute(rel) || rel === ".." || rel.startsWith(".." + sep);
}
assert.ok(separate(original, copy) && separate(copy, original), "Select two independent directories");

async function digest(file) {
	const hash = createHash("sha256");
	for await (const chunk of createReadStream(file)) hash.update(chunk);
	return hash.digest("hex");
}

const stats = { files: 0, directories: 0, bytes: 0 };
async function compare(left, right) {
	const entries = (await readdir(left)).sort();
	const others = (await readdir(right)).sort();
	assert.ok(entries.length === others.length && entries.every((name, i) => name === others[i]), "Different directory entries");
	for (const name of entries) {
		const a = join(left, name);
		const b = join(right, name);
		const [sa, sb] = await Promise.all([lstat(a), lstat(b)]);
		if (sa.isDirectory() && sb.isDirectory()) {
			stats.directories++;
			await compare(a, b);
			continue;
		}
		assert.ok(sa.isFile() && sb.isFile() && sa.size === sb.size, "File type or size mismatch");
		const [ha, hb] = await Promise.all([digest(a), digest(b)]);
		assert.ok(ha === hb, "File contents differ");
		stats.files++;
		stats.bytes += sa.size;
	}
}
await compare(original, copy);
console.log(JSON.stringify({ verified: true, algorithm: "SHA-256", ...stats }));
