import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { randomBytes } from "node:crypto";
import { verifyRelay } from "./relay-checks.mjs";
import { chromium } from "playwright-core";
import { WebSocket } from "ws";

async function localPort() {
	const listener = createServer().listen(0, "127.0.0.1");
	await once(listener, "listening");
	const port = listener.address().port;
	await new Promise((resolve) => listener.close(resolve));
	return port;
}
function launch(script, env, log, preload = []) {
	const child = spawn(process.execPath, [...preload, script], {
		env,
		stdio: ["ignore", "pipe", "pipe"],
		windowsHide: true,
	});
	const lines = [];
	child.stdout.setEncoding("utf8");
	child.stdout.on("data", (data) => {
		log.push(data);
		lines.push(data);
	});
	child.stderr.on("data", (data) => log.push(data.toString()));
	return {
		child,
		async ready(event) {
			const deadline = Date.now() + 10000;
			while (!lines.join("").includes(`"event":"${event}"`)) {
				if (child.exitCode !== null || Date.now() > deadline)
					throw Error(`Process did not reach ${event}`);
				await new Promise((resolve) => setTimeout(resolve, 30));
			}
		},
		async kill() {
			if (child.exitCode !== null || child.signalCode !== null) return;
			const exit = once(child, "exit");
			child.kill("SIGKILL");
			await exit;
		},
	};
}
async function textIs(page, selector, value) {
	await page.waitForFunction(
		([sel, expected]) => document.querySelector(sel)?.textContent === expected,
		[selector, value],
		{ timeout: 10000 },
	);
}
test("live relay, five roles, private WS frames, refresh, host kill and relay restart", {
	timeout: 90000,
}, async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "showbase-browser-")),
		log = [];
	const env = {
		...process.env,
		SHOWBASE_DATA: dir,
		SHOWBASE_TRANSPORT: "protected",
		SHOWBASE_PUBLIC_LISTING: "no",
		SHOWBASE_DIRECTORY_JWT_FILE: "",
		SHOWBASE_PORT: String(await localPort()),
	};
	delete env.SHOWBASE_TURN_HOST;
	const origin = `http://127.0.0.1:${env.SHOWBASE_PORT}`;
	const setup = launch("scripts/setup.mjs", env, log);
	assert.equal((await once(setup.child, "exit"))[0], 0);
	let relay = launch("dist/apps/relay/main.js", env, log),
		host,
		browser;
	t.after(async () => {
		try {
			await browser?.close();
		} finally {
			await host?.kill();
			await relay.kill();
			await rm(dir, { recursive: true, force: true });
		}
	});
	await relay.ready("relay_ready");
	host = launch("dist/apps/host-cli/main.js", env, log, [
		"--import",
		"./tests/fixtures/crash-before-ack.mjs",
	]);
	await host.ready("room_online");
	const links = JSON.parse(await readFile(join(dir, "invites.json"), "utf8"));
	browser = await chromium.launch({
		channel: process.env.SHOWBASE_BROWSER ?? "chrome",
		headless: true,
	});
	t.diagnostic(`Browser ${browser.version()}`);
	const pageErrors = [];
	async function enter(role, name, options = {}) {
		const ctx = await browser.newContext(options),
			page = await ctx.newPage(),
			received = [],
			sent = [];
		page.on("pageerror", (err) => pageErrors.push(err.message));
		page.on("websocket", (ws) => {
			ws.on("framereceived", (ev) => { if (ev.payload !== "showbase:alive") received.push(String(ev.payload)); });
			ws.on("framesent", (ev) => { if (ev.payload !== "showbase:keepalive") sent.push(String(ev.payload)); });
		});
		await page.goto(links[role]);
		if (role === "admin") {
			await page.locator("#nick").waitFor();
			await page.reload();
		}
		if (role !== "overlay") {
			await page.getByLabel("Имя", { exact: true }).fill(name);
			await page.getByRole("button", { name: "Войти" }).click();
		}
		await textIs(page, "#status", "На связи");
		return { page, received, sent };
	}
	const owner = await enter("owner", "Ведущий"),
		admin = await enter("admin", "Оператор");
	const a = await enter("player", "Аня", {
			viewport: { width: 375, height: 720 },
		}),
		b = await enter("player", "Борис");
	const spectator = await enter("spectator", "Зритель"),
		overlay = await enter("overlay", "OBS");
	const all = [owner, admin, a, b, spectator, overlay];
	for (const peer of all)
		assert.ok(
			peer.received.every((frame) => JSON.parse(frame).type !== "rtc-offer"),
		);
	assert.equal(new URL(admin.page.url()).hash, "");
	assert.equal(await spectator.page.getByRole("button").count(), 0);
	assert.equal(await overlay.page.getByRole("button").count(), 0);
	const personal = await a.page.locator("#personal").innerText(),
		other = await b.page.locator("#personal").innerText();
	assert.notEqual(personal, other);
	await admin.page.getByRole("button", { name: "Начать раунд" }).click();
	const crash = once(host.child, "exit");
	await a.page.getByRole("button", { name: "Добавить очко" }).click();
	assert.equal((await crash)[0], 72);
	const inc = a.sent
		.map((s) => JSON.parse(s))
		.find((m) => m.kind === "increment");
	assert.ok(inc);
	assert.ok(
		!a.received
			.map((s) => JSON.parse(s))
			.some((m) => m.type === "ack" && m.id === inc.id),
	);
	await textIs(
		a.page,
		"#status",
		"Связь прервана. Восстанавливаем подключение…",
	);
	assert.equal(
		await a.page.getByRole("button", { name: "Добавить очко" }).isDisabled(),
		true,
	);
	host = launch("dist/apps/host-cli/main.js", env, log);
	await host.ready("room_online");
	for (const { page } of all) {
		await textIs(page, "#status", "На связи");
		await textIs(page, "#score", "1");
	}
	assert.equal(
		a.sent
			.map((s) => JSON.parse(s))
			.filter((m) => m.type === "command" && m.id === inc.id).length,
		2,
	);
	assert.ok(
		a.received
			.map((s) => JSON.parse(s))
			.some((m) => m.type === "ack" && m.id === inc.id && m.revision === 2),
	);
	await a.page.reload();
	await textIs(a.page, "#status", "На связи");
	assert.equal(await a.page.locator("#personal").innerText(), personal);
	await relay.kill();
	await textIs(
		a.page,
		"#status",
		"Связь прервана. Восстанавливаем подключение…",
	);
	relay = launch("dist/apps/relay/main.js", env, log);
	await relay.ready("relay_ready");
	for (const { page } of all) await textIs(page, "#status", "На связи");
	await b.page.getByRole("button", { name: "Добавить очко" }).click();
	for (const { page } of all) await textIs(page, "#score", "2");
	assert.equal(await a.page.locator("#personal").innerText(), personal);
	for (const client of all) {
		if (client !== a) assert.ok(!client.received.join("").includes(personal));
		if (client !== b) assert.ok(!client.received.join("").includes(other));
	}
	for (const path of [
		"/app.js",
		"/registry.js",
		"/frames.js",
		"/strings.js",
		"/games/test-game/ui.js",
	]) {
		const res = await fetch(origin + path);
		assert.equal(res.status, 200);
		const body = await res.text();
		assert.ok(!body.includes(personal) && !body.includes(other));
	}
	assert.ok(!log.join("").includes(personal) && !log.join("").includes(other));
	assert.deepEqual(pageErrors, []);
	await verifyRelay(origin, inc.room);
	await textIs(a.page, "#score", "2");
	// Same-origin control and host identity are checked on the actual listener.
	const wsBase = origin.replace("http:", "ws:");
	const badOrigin = new WebSocket(`${wsBase}/room`, {
		origin: "http://example.invalid",
	});
	const [err] = await once(badOrigin, "error");
	assert.match(err.message, /403/);
	const invalidHost = new WebSocket(`${wsBase}/host`);
	await once(invalidHost, "open");
	invalidHost.send(
		JSON.stringify({
			type: "register",
			v: 1,
			room: inc.room,
			device: randomBytes(32).toString("hex"),
		}),
	);
	const [reply] = await once(invalidHost, "message");
	assert.equal(JSON.parse(reply).code, "UNAUTHENTICATED");
	const blocked = await fetch(`${origin}/.showbase/device.key`);
	assert.equal(blocked.status, 404);
});
