// Read-only check of the download offered to visitors on the primary site.
import assert from "node:assert/strict";
import { createHash, createPublicKey, verify } from "node:crypto";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";

const [version, commit] = process.argv.slice(2);
assert.match(version ?? "", /^\d+\.\d+\.\d+$/);
assert.match(commit ?? "", /^[0-9a-f]{40}$/);
const origin = "https://showbase-swart.vercel.app";
const assets = `https://github.com/STREAMPROJECTS/showbase/releases/download/v${version}`;
const installer = assets + "/Showbase-Setup.exe";
const get = async (url) => {
	const response = await fetch(url, { signal: AbortSignal.timeout(90000) });
	assert.equal(response.status, 200, url);
	return response;
};
const site = await (await get(origin + "/build-manifest.json")).json();
assert.equal(site.commit, commit);
assert.equal(site.version, version);
assert.equal(site.channel, "production");
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
	for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
		const page = await browser.newPage({ viewport });
		await page.goto(origin + "/#download");
		await page.locator(`main a[href="${installer}"]`).first().waitFor();
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
		await page.close();
	}
} finally {
	await browser.close();
}
const xml = await readFile(new URL("../apps/desktop/assets/release-public.xml", import.meta.url), "utf8");
const field = (tag) => Buffer.from(xml.match(new RegExp(`<${tag}>([^<]+)</${tag}>`))[1], "base64").toString("base64url");
const key = createPublicKey({ format: "jwk", key: { kty: "RSA", n: field("Modulus"), e: field("Exponent") } });
const raw = Buffer.from(await (await get(assets + "/updates.json")).arrayBuffer());
const signature = Buffer.from(await (await get(assets + "/updates.sig")).arrayBuffer());
assert.ok(verify("sha256", raw, key, signature), "Public update signature");
const manifest = JSON.parse(raw);
assert.equal(manifest.version, version);
assert.equal(manifest.platform, "windows-x64");
assert.ok(Date.parse(manifest.expiresUtc) > Date.now());
assert.ok(Number.isSafeInteger(manifest.bytes) && manifest.bytes > 0 && manifest.bytes <= 100 * 1024 * 1024);
// The file of the site and the file of the program's own update are the same installer.
await Promise.all([installer, assets + "/Showbase-Alpha-Setup.exe"].map(async (url) => {
	let bytes = 0;
	const digest = createHash("sha256");
	for await (const chunk of (await get(url)).body) {
		bytes += chunk.length;
		assert.ok(bytes <= manifest.bytes);
		digest.update(chunk);
	}
	assert.equal(bytes, manifest.bytes, url);
	assert.equal(digest.digest("hex"), manifest.sha256, url);
}));
const built = await (await get(assets + "/build-manifest.json")).json();
assert.equal(built.commit, commit);
assert.equal(built.version, version);
assert.equal(built.dirty, false);
console.log(`PASS primary site at ${commit}, desktop and mobile download links, signed Windows ${version}, ${manifest.bytes} bytes under both names`);
