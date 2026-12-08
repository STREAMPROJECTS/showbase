// Explicit live acceptance test. Use two dedicated test accounts and an installed Windows runtime.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { chromium } from "playwright-core";

const runtime = process.argv[2];
if (
	!runtime ||
	["A", "B"].some((key) =>
		["USER", "PASS"].some(
			(field) => !process.env[`SHOWBASE_QA_${key}_${field}`],
		),
	)
)
	throw Error(
		"Pass an installed runtime directory and both test accounts through SHOWBASE_QA_A/B_USER/PASS",
	);
const site = "https://showbase-swart.vercel.app";
const profile = await mkdtemp(join(tmpdir(), "showbase-public-test-"));
const env = {
	...process.env,
	SHOWBASE_DIAGNOSTIC_MODULE: "1",
	SHOWBASE_PROFILE: profile,
	SHOWBASE_PLATFORM_PORT: "4380",
};
for (const key of Object.keys(env))
	if (/^(SHOWBASE_QA_|SUPABASE_|GH_TOKEN|VERCEL_TOKEN|CLOUDFLARE_)/.test(key))
		delete env[key];
const host = spawn(join(runtime, "node.exe"), ["supervisor.mjs"], {
	cwd: runtime,
	env,
	windowsHide: true,
	stdio: ["pipe", "pipe", "ignore"],
});
let state, outcome, fault;
createInterface({ input: host.stdout }).on("line", (line) => {
	const event = JSON.parse(line);
	if (event.type === "state") state = event;
	if (event.type === "error") fault = event.message;
	if (event.type === "done") outcome = true;
});
async function until(check, timeout = 65000) {
	const end = Date.now() + timeout;
	while (!check()) {
		if (Date.now() > end || host.exitCode !== null)
			throw Error("Timed out waiting for installed Host");
		await new Promise((r) => setTimeout(r, 150));
	}
}
async function command(cmd, value) {
	outcome = false;
	fault = null;
	host.stdin.write(JSON.stringify({ cmd, value }) + "\n");
	await until(() => outcome);
	if (fault) throw Error(fault);
}
async function account(prefix) {
	let cookie = "";
	async function api(action, body) {
		const r = await fetch(site + "/api/" + action, {
			method: body ? "POST" : "GET",
			headers: {
				Origin: site,
				...(cookie ? { Cookie: cookie } : {}),
				...(body ? { "Content-Type": "application/json" } : {}),
			},
			body: body ? JSON.stringify(body) : undefined,
			signal: AbortSignal.timeout(15000),
		});
		const headers = r.headers.getSetCookie();
		if (headers.length) cookie = headers.map((v) => v.split(";")[0]).join("; ");
		return { status: r.status, data: await r.json() };
	}
	const logged = await api("login", {
		email: process.env[prefix + "_USER"],
		password: process.env[prefix + "_PASS"],
	});
	assert.equal(logged.status, 200, "public GoTrue login");
	return { api, user: logged.data.user };
}
let browser, registration, owner;
try {
	owner = await account("SHOWBASE_QA_A");
	const other = await account("SHOWBASE_QA_B");
	assert.notEqual(owner.user.id, other.user.id);
	const updated = await owner.api("profile", { name: owner.user.name });
	assert.equal(updated.status, 200);
	assert.equal(updated.data.user.id, owner.user.id);
	assert.equal(
		(await owner.api("library", { gameId: "showbase.test-game" })).status,
		409,
	);
	assert.equal((await other.api("session")).data.library.length, 0);
	assert.equal((await other.api("library", { gameId: "lotomal" })).status, 409);
	await until(() => state !== undefined);
	await command("install");
	await command("public-pilot", true);
	await command("guests", false);
	await command("mode", "direct-only");
	await command("start");
	assert.ok(state.code && state.pairingId && !state.online);
	registration = { code: state.code, device: state.pairingId, revoke: false };
	const admitted = await owner.api("device", registration);
	assert.equal(admitted.status, 200, admitted.data.error);
	await until(() => state.online);
	assert.equal(
		(await other.api("device", { ...registration, revoke: true })).status,
		400,
	);
	const recent = JSON.parse(
		await readFile(join(state.data, "recent-room.json"), "utf8"),
	);
	const links = JSON.parse(
		await readFile(
			join(state.data, "rooms", recent.id, "invites.json"),
			"utf8",
		),
	);
	assert.equal(new URL(links.player).origin, site);
	const lobbies = (await owner.api("lobbies")).data.lobbies;
	assert.ok(!lobbies.some((row) => row.code === state.code));
	browser = await chromium.launch({ channel: "chrome", headless: true, env });
	async function enter(url, name) {
		const ctx = await browser.newContext(),
			page = await ctx.newPage();
		await page.goto(url);
		await page.getByLabel("Имя", { exact: true }).fill(name);
		await page.getByRole("button", { name: "Войти", exact: true }).click();
		await page.waitForFunction(
			() => document.querySelector("#status")?.textContent === "На связи",
			null,
			{ timeout: 30000 },
		);
		return page;
	}
	const lead = await enter(links.local_owner, "Ведущий"),
		player = await enter(links.player, "Игрок");
	await lead.getByRole("button", { name: "Начать раунд" }).click();
	await player.getByRole("button", { name: "Добавить очко" }).click();
	await lead.waitForFunction(
		() => document.querySelector("#score")?.textContent === "1",
	);
	assert.match(await player.locator("#transport").innerText(), /WebRTC/i);
	await player.reload();
	await player.waitForFunction(
		() =>
			document.querySelector("#score")?.textContent === "1" &&
			document.querySelector("#status")?.textContent === "На связи",
	);
	assert.equal(
		(await owner.api("device", { ...registration, revoke: true })).status,
		200,
	);
	await until(() => !state.online);
	await player.waitForFunction(
		() => document.querySelector("#status")?.textContent !== "На связи",
	);
	registration = null;
	console.log(
		"PASS two real accounts, isolated libraries, public device enrollment, cross-account refusal, hidden room, installed Host and browser direct-only +1, reload, owner revocation and client disconnect.",
	);
} finally {
	if (registration && owner)
		await owner
			.api("device", { ...registration, revoke: true })
			.catch(() => {});
	if (browser) await browser.close();
	if (host.exitCode === null) {
		const exited = once(host, "exit");
		host.stdin.write('{"cmd":"quit"}\n');
		await exited;
	}
	await rm(profile, { recursive: true, force: true });
}
