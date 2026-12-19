import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { chromium } from "playwright-core";
import { stand } from "./stand.mjs";

// The fixture has its own listener, ephemeral users, and loopback-only relay allocations.
test("browser and Host play and resume through their own TURN when direct ICE is disabled", {
	timeout: 60000,
}, async (t) => {
	const secret = randomBytes(32).toString("hex");
	const binary =
		process.env.SHOWBASE_TEST_TURN_BINARY ??
		resolve(
			"test-results/turn-tools",
			process.platform === "win32" ? "loopback-turn.exe" : "loopback-turn",
		);
	const proc = spawn(binary, [], {
		env: { ...process.env, SHOWBASE_FIXTURE_SECRET: secret },
		stdio: ["pipe", "pipe", "inherit"],
		windowsHide: true,
	});
	const exit = once(proc, "exit");
	t.after(async () => {
		proc.stdin.end();
		await exit;
	});
	const lines = createInterface({ input: proc.stdout });
	const allocations = { host: new Set(), player: new Set() };
	lines.on("line", (line) => {
		const [role, port] = line.split(" ");
		if (role === "host" || role === "player")
			allocations[role].add(Number(port));
	});
	const [line] = await Promise.race([
		once(lines, "line"),
		exit.then(() => {
			throw Error("TURN fixture failed to start");
		}),
	]);
	const port = Number(line);
	assert.ok(Number.isInteger(port) && port > 0);

	const s = await stand({
		SHOWBASE_TRANSPORT: "prefer-direct",
		SHOWBASE_ACCEPT_IP_EXPOSURE: "yes",
	});
	t.after(() => s.close());
	const dev = await s.setup("turn");
	Object.assign(dev.env, {
		SHOWBASE_TURN_HOST: "127.0.0.1",
		SHOWBASE_TURN_PORT: String(port),
		SHOWBASE_TURN_REST_SECRET: secret,
		SHOWBASE_TURN_ONLY: "yes",
	});
	const relay = await s.relay(),
		host = await s.host(dev);
	await host.ready("room_online");
	const b = await chromium.launch({
		channel: process.env.SHOWBASE_BROWSER ?? "chrome",
	});
	t.after(() => b.close());
	const owner = await b.newPage();
	await owner.goto(host.links.local_owner);
	await owner.getByLabel("Имя", { exact: true }).fill("Host");
	await owner.getByRole("button", { name: "Войти" }).click();
	await owner.getByRole("button", { name: "Начать раунд" }).click();
	const p = await b.newPage();
	const wsFrames = [];
	p.on("websocket", (ws) => {
		for (const event of ["framesent", "framereceived"])
			ws.on(event, (f) => {
				if (["showbase:keepalive", "showbase:alive"].includes(f.payload)) return;
				const msg = JSON.parse(f.payload);
				wsFrames.push(msg.type);
				if (msg.type === "rtc-offer") {
					const candidates = msg.sdp.match(/^a=candidate:.*$/gm) ?? [];
					assert.ok(
						candidates.length > 0 &&
							candidates.every((c) => c.includes(" typ relay")),
					);
					assert.ok(!f.payload.includes(secret));
					assert.ok(msg.turn.only);
					assert.match(msg.turn.username, /^\d+:player-/);
				}
			});
	});
	// A test network policy excludes host/srflx/prflx routes at both endpoints.
	await p.addInitScript(() => {
		const Native = window.RTCPeerConnection;
		window.RTCPeerConnection = class extends Native {
			constructor(config) {
				super(config);
				window.turnTestPeer = this;
			}
		};
	});
	await p.goto(host.links.player);
	await p.getByLabel("Имя", { exact: true }).fill("Player");
	await p.getByRole("button", { name: "Войти" }).click();
	async function selected() {
		await p.waitForFunction(
			() =>
				document
					.querySelector("#transport")
					?.textContent.includes("TURN организатора"),
			null,
			{ timeout: 18000 },
		);
		return p.evaluate(async () => {
			const stats = await window.turnTestPeer.getStats();
			const transport = [...stats.values()].find(
				(v) => v.type === "transport" && v.selectedCandidatePairId,
			);
			const pair = stats.get(transport.selectedCandidatePairId);
			return {
				local: stats.get(pair.localCandidateId)?.candidateType,
				remote: stats.get(pair.remoteCandidateId)?.candidateType,
				localPort: stats.get(pair.localCandidateId)?.port,
				remotePort: stats.get(pair.remoteCandidateId)?.port,
				state: pair.state,
			};
		});
	}
	async function confirmRoute() {
		const pair = await selected();
		assert.equal(pair.state, "succeeded");
		assert.equal(pair.local, "relay");
		assert.ok(
			allocations.player.has(pair.localPort),
			"selected client port must match its authenticated TURN allocation",
		);
		assert.equal(pair.remote, "relay");
		assert.ok(
			allocations.host.has(pair.remotePort),
			"selected host port must match its authenticated TURN allocation",
		);
	}
	await confirmRoute();
	const personal = await p.locator("#personal").innerText(),
		before = await relay.stats();
	wsFrames.length = 0;
	await p.getByRole("button", { name: "Добавить очко" }).click();
	await p.waitForFunction(
		() => document.querySelector("#score")?.textContent === "1",
	);
	const after = await relay.stats();
	assert.equal(after.inFrames, before.inFrames);
	assert.equal(after.outFrames, before.outFrames);
	// The player enters through the server; once the TURN route is open, the game leaves it.
	assert.equal(
		wsFrames.some((f) => ["snapshot", "delta", "ack", "command"].includes(f)),
		false,
	);
	await p.reload();
	await confirmRoute();
	assert.equal(await p.locator("#personal").innerText(), personal);
	await p.getByRole("button", { name: "Добавить очко" }).click();
	await owner.waitForFunction(
		() => document.querySelector("#score")?.textContent === "2",
	);
});
