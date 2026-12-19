import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import { freePort, sleep, stand } from "./stand.mjs";
import { chromium } from "playwright-core";
import { SupabaseBroadcast } from "../dist/apps/relay/supabase-broadcast.js";

const exec = promisify(execFile);
const project = `showbase-rt-test-${randomUUID().slice(0, 8)}`,
	port = await freePort();
const origin = `http://127.0.0.1:${port}`,
	secret = randomBytes(32).toString("hex");
const env = {
	...process.env,
	SHOWBASE_FIXTURE_PORT: String(port),
	SHOWBASE_FIXTURE_PG: randomBytes(32).toString("hex"),
	SHOWBASE_FIXTURE_ENC: randomBytes(8).toString("hex"),
	SHOWBASE_FIXTURE_JWT: secret,
	SHOWBASE_FIXTURE_BASE: randomBytes(64).toString("hex"),
	SHOWBASE_FIXTURE_COOKIE: randomBytes(24).toString("hex"),
};
const compose = (...args) =>
	exec(
		"docker",
		[
			"compose",
			"--project-name",
			project,
			"-f",
			resolve("tests/fixtures/supabase/compose.yaml"),
			...args,
		],
		{ env, timeout: 120000, windowsHide: true, maxBuffer: 1 << 20 },
	);
function jwt(claims) {
	const base64 = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
	const input =
		base64({ alg: "HS256", typ: "JWT" }) +
		"." +
		base64({
			...claims,
			exp: Math.ceil(Date.now() / 1000) + 300,
			iat: Math.floor(Date.now() / 1000),
		});
	return (
		`${input}.${createHmac("sha256", secret).update(input).digest("base64url")}`
	);
}
const key = jwt({ role: "anon" }),
	user = { role: "authenticated", sub: randomUUID(), aud: "authenticated" };
const access = jwt({
	...user,
	app_metadata: { showbase_signaling: "answer-gateway" },
});
let local, browser;
try {
	await compose("up", "-d", "--pull", "never");
	let ready = false,
		health = "no HTTP response";
	for (let i = 0; i < 55; i++) {
		try {
			const result = await fetch(
				`${origin}/realtime/v1/api/tenants/realtime-dev/health`,
				{
					headers: { authorization: `Bearer ${key}` },
					signal: AbortSignal.timeout(3000),
				},
			);
			health = String(result.status);
			if (result.ok) {
				ready = true;
				break;
			}
		} catch {}
		await sleep(1000);
	}
	if (!ready) {
		const diagnostics = (
			await compose("logs", "--no-color", "--tail", "180", "realtime")
		).stdout;
		const reason =
			diagnostics.match(
				/(?:schema|role|function|relation|extension|publication) "[a-z0-9_.()]+" does not exist/i,
			)?.[0] ?? "check local gateway";
		throw Error(
			`Local Realtime tenant failed health check (${health}): ${reason}`,
		);
	}
	const policy = await readFile(
		"deploy/signaling/private-broadcast.sql",
		"utf8",
	);
	await compose(
		"exec",
		"-T",
		"db",
		"psql",
		"-X",
		"-v",
		"ON_ERROR_STOP=1",
		"-U",
		"supabase_admin",
		"-d",
		"postgres",
		"-c",
		policy,
	);
	const unauthorized = new SupabaseBroadcast(origin, key, jwt(user));
	const rejected = await unauthorized.open(() => {}).catch(() => undefined);
	rejected?.close();
	assert.equal(
		rejected,
		undefined,
		"unauthorized private broadcast subscription",
	);
	let seen;
	const permitted = new SupabaseBroadcast(origin, key, access);
	const probe = await permitted.open((answer) => {
		seen = answer;
	});
	try {
		await probe.publish("local fixture probe");
		for (let i = 0; i < 50 && !seen; i++) await sleep(40);
		assert.equal(seen, "local fixture probe");
	} finally {
		probe.close();
	}
	local = await stand({
		SHOWBASE_SIGNALING: "supabase",
		SHOWBASE_TRANSPORT: "direct-only",
		SHOWBASE_ACCEPT_IP_EXPOSURE: "yes",
		SHOWBASE_SIGNAL_SUPABASE_ORIGIN: origin,
		SHOWBASE_SIGNAL_PUBLISHABLE_KEY: key,
		SHOWBASE_SIGNAL_ACCESS_TOKEN: access,
	});
	const dev = await local.setup("supabase");
	await local.relay();
	const host = await local.host(dev);
	await host.ready("room_online");
	browser = await chromium.launch({
		channel: process.env.SHOWBASE_BROWSER ?? "chrome",
	});
	const owner = await browser.newPage(),
		player = await browser.newPage();
	const answer = player.waitForResponse((res) =>
		res.url().endsWith("/api/rendezvous/answer"),
	);
	const frames = [];
	player.on("websocket", (ws) =>
		ws.on("framesent", (f) => { if (f.payload !== "showbase:keepalive") frames.push(JSON.parse(f.payload).type); }),
	);
	for (const [page, role] of [
		[owner, "local_owner"],
		[player, "player"],
	]) {
		await page.goto(host.links[role]);
		await page.getByLabel("Имя", { exact: true }).fill(role);
		await page.getByRole("button", { name: "Войти" }).click();
	}
	assert.equal((await answer).status(), 202);
	await owner.getByRole("button", { name: "Начать раунд" }).click();
	await player.getByRole("button", { name: "Добавить очко" }).click();
	await owner.waitForFunction(
		() => document.querySelector("#score").textContent === "1",
	);
	assert.ok(!frames.includes("signal") && !frames.includes("command"));
	console.log(
		"PASS: local Supabase Realtime with RLS, HTTPS adapter contract, browser command and durable view.",
	);
} catch (error) {
	const raw=(await compose("logs","--no-color","--tail","120","realtime").catch(()=>({stdout:""}))).stdout;
	const codes=[...new Set(raw.match(/(?:Invalid[A-Z][A-Za-z]+|UnableTo[A-Z][A-Za-z]+|[A-Za-z]+Error|Unauthorized|jwt_expired|tenant_not_found|Token has expired|not yet valid)/g) || [])];
	const clock=(await compose("exec","-T","db","date","+%s").catch(()=>({stdout:"0"}))).stdout;
	console.error(JSON.stringify({codes,containerClockDeltaSeconds:Number(clock.trim())-Math.floor(Date.now()/1000)}));
	throw error;
} finally {
	await browser?.close();
	await local?.close();
	await compose("down", "--volumes"); // Unique project; its PostgreSQL is tmpfs.
}
