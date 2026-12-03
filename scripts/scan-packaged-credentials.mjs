import { createReadStream } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

// Gitleaks scans text. The launcher and native dependencies can also contain
// ASCII or UTF-16 string literals. Never print the matching bytes.
const credential = /(?:github_pat_[A-Za-z0-9_]{32,}|gh[pousr]_[A-Za-z0-9]{30,}|cfat_[A-Za-z0-9_-]{24,}|sbp_[a-f0-9]{32,}|vcp_[A-Za-z0-9_-]{24,})/;
let files = 0;
let bytes = 0;
async function scan(directory) {
	for (const entry of await readdir(directory, { withFileTypes: true })) {
		const path = join(directory, entry.name);
		if (entry.isDirectory()) {
			await scan(path);
			continue;
		}
		if (!entry.isFile()) throw Error("Unexpected non-file in audited directory");
		let tail = Buffer.alloc(0);
		for await (const chunk of createReadStream(path, { highWaterMark: 1024 * 1024 })) {
			bytes += chunk.length;
			const data = Buffer.concat([tail, chunk]);
			if (credential.test(data.toString("latin1")) ||
				credential.test(data.toString("utf16le")) ||
				credential.test(data.subarray(1).toString("utf16le")))
				throw Error("Provider credential pattern in packaged bytes; value redacted");
			// Covers the longest prefix and its required run of UTF-16 characters.
			tail = data.subarray(-160);
		}
		files++;
	}
}
const directories = process.argv.slice(2);
if (!directories.length) throw Error("Pass an installed payload or release directory");
for (const directory of directories) await scan(directory);
console.log(`PASS packaged credential patterns: ${files} files, ${bytes} bytes`);
