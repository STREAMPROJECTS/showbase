// Writes the checksums of changed Lotomal files into games/lotomal-original/files.json: the build takes only files that match it.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const base = new URL("../games/lotomal-original/", import.meta.url);
const list = new URL("files.json", base);
const text = readFileSync(list, "utf8");
const files = JSON.parse(text);
let changed = 0;
for (const [name, old] of Object.entries(files)) {
	const sum = createHash("sha256").update(readFileSync(new URL(name, base))).digest("hex");
	if (sum === old) continue;
	files[name] = sum;
	changed++;
	console.log(name);
}
// The folder is kept byte for byte (-text), its list too.
const eol = text.includes("\r\n") ? "\r\n" : "\n";
if (changed) writeFileSync(list, (JSON.stringify(files, null, 2) + (text.endsWith("\n") ? "\n" : "")).replaceAll("\n", eol));
console.log(`${changed} changed of ${Object.keys(files).length}`);
