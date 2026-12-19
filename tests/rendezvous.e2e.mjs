import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { WebSocketServer } from "ws";
import { chromium } from "playwright-core";
import { stand, sleep } from "./stand.mjs";

async function realtimeContract() {
	const jwt = [
			"local",
			Buffer.from(JSON.stringify({ role: "authenticated" })).toString(
				"base64url",
			),
			randomBytes(32).toString("hex"),
		].join("."),
		key = "sb_publishable_" + randomBytes(16).toString("hex");
	const topics = new Map(),
		events = [];
	const server = createServer(async (req, res) => {
		const m =
			/^\/realtime\/v1\/api\/broadcast\/([^/]+)\/events\/answer\?private=true$/.exec(
				req.url,
			);
		if (
			req.method !== "POST" ||
			!m ||
			req.headers.authorization !== `Bearer ${jwt}` ||
			req.headers.apikey !== key
		) {
			res.writeHead(403).end();
			return;
		}
		const topic = `realtime:${decodeURIComponent(m[1])}`,
			ws = topics.get(topic);
		if (!ws) {
			res.writeHead(404).end();
			return;
		}
		const chunks = [];
		for await (const chunk of req) chunks.push(chunk);
		const data = JSON.parse(Buffer.concat(chunks).toString());
		assert.deepEqual(Object.keys(data), ["answer"]);
		assert.ok(data.answer.includes("m=application"));
		events.push("answer");
		ws.send(
			JSON.stringify({
				topic,
				event: "broadcast",
				payload: { type: "broadcast", event: "answer", payload: data },
			}),
		);
		res.writeHead(202).end();
	});
	const wss = new WebSocketServer({ server, maxPayload: 16384 });
	wss.on("connection", (ws, req) => {
		const url = new URL(req.url, "http://localhost");
		assert.equal(url.searchParams.get("apikey"), key);
		assert.equal(url.searchParams.get("vsn"), "1.0.0");
		ws.once("message", (raw) => {
			const msg = JSON.parse(raw.toString());
			assert.equal(msg.event, "phx_join");
			assert.equal(msg.payload.access_token, jwt);
			assert.equal(msg.payload.config.private, true);
			assert.equal(msg.payload.config.presence.enabled, false);
			assert.match(msg.topic, /^realtime:showbase:answer:/);
			topics.set(msg.topic, ws);
			ws.once("close", () => topics.delete(msg.topic));
			ws.send(
				JSON.stringify({
					topic: msg.topic,
					event: "phx_reply",
					ref: msg.ref,
					payload: { status: "ok", response: {} },
				}),
			);
		});
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	return {
		events,
		topics,
		env: {
			SHOWBASE_SIGNAL_SUPABASE_ORIGIN: `http://127.0.0.1:${server.address().port}`,
			SHOWBASE_SIGNAL_PUBLISHABLE_KEY: key,
			SHOWBASE_SIGNAL_ACCESS_TOKEN: jwt,
		},
		close() {
			for (const ws of wss.clients) ws.terminate();
			wss.close();
			server.closeAllConnections();
			server.close();
		},
	};
}

for (const mode of ["https", "supabase"])
	test("live WebRTC with " +
		mode +
		" answer rendezvous, replay rejection and revocation", {
		timeout: 45000,
	}, async (t) => {
		const provider = mode === "supabase" ? await realtimeContract() : undefined;
		t.after(() => provider?.close());
		const s = await stand({
			SHOWBASE_TRANSPORT: "direct-only",
			SHOWBASE_ACCEPT_IP_EXPOSURE: "yes",
			SHOWBASE_SIGNALING: mode,
			...provider?.env,
		});
		t.after(() => s.close());
		const dev = await s.setup("rendezvous");
		await s.relay();
		const host = await s.host(dev);
		await host.ready("room_online");
		const browser = await chromium.launch({
			channel: process.env.SHOWBASE_BROWSER ?? "chrome",
		});
		t.after(() => browser.close());
		const owner = await browser.newPage(),
			player = await browser.newPage();
		const events = [];
		player.on("websocket", (ws) =>
			ws.on("framesent", (f) => { if (f.payload !== "showbase:keepalive") events.push(JSON.parse(f.payload).type); }),
		);
		const http = player.waitForResponse((res) =>
			res.url().endsWith("/api/rendezvous/answer"),
		);
		async function enter(page, url, name) {
			await page.goto(url);
			await page.getByLabel("Имя", { exact: true }).fill(name);
			await page.getByRole("button", { name: "Войти" }).click();
		}
		await enter(owner, host.links.local_owner, "Host");
		await owner.getByRole("button", { name: "Начать раунд" }).click();
		await enter(player, host.links.player, "Guest");
		const res = await http;
		assert.equal(res.status(), 202);
		const req = res.request(),
			headers = await req.allHeaders();
		await player.getByRole("button", { name: "Добавить очко" }).click();
		await owner.waitForFunction(
			() => document.querySelector("#score").textContent === "1",
		);
		assert.ok(!events.includes("signal") && !events.includes("command"));
		const replay = await fetch(req.url(), {
			method: "POST",
			headers: {
				"content-type": "application/json",
				origin: s.base.SHOWBASE_WEB_ORIGIN,
				authorization: headers.authorization,
			},
			body: req.postData(),
		});
		assert.equal(replay.status, 403);
		if (provider) {
			assert.deepEqual(provider.events, ["answer"]);
			for (let i = 0; i < 60 && provider.topics.size; i++) await sleep(100);
			assert.equal(provider.topics.size, 0);
		}
		assert.equal(
			await s.run("scripts/manage-device.mjs", s.base, ["revoke", dev.id]).done,
			0,
		);
		await host.ready("registration_rejected");
		assert.equal((await host.stats()).rtc.ready, 0);
	});

test("answer cannot reach a revoked host even with a live unspent ticket", {
	timeout: 15000,
}, async (t) => {
	const s = await stand({
		SHOWBASE_TRANSPORT: "direct-only",
		SHOWBASE_ACCEPT_IP_EXPOSURE: "yes",
		SHOWBASE_SIGNALING: "https",
	});
	t.after(() => s.close());
	const dev = await s.setup("stale");
	await s.relay();
	const h = await s.host(dev);
	await h.ready("room_online");
	const wire = await s.wire();
	wire.send({
		v: 1,
		type: "join",
		room: h.code,
		role: "player",
		name: "Local",
		proof: randomBytes(32).toString("hex"),
		resume: false,
		rtc: true,
	});
	wire.send((await wire.next()).m);
	const offer = (await wire.next()).m;
	assert.match(offer.rendezvous, /^[0-9a-f]{64}$/);
	const url = new URL("/api/rendezvous/answer", s.base.SHOWBASE_WEB_ORIGIN);
	const post = (origin, body) =>
		fetch(url, {
			method: "POST",
			headers: {
				authorization: `Bearer ${offer.rendezvous}`,
				"content-type": "application/json",
				origin,
			},
			body: JSON.stringify(body),
		});
	assert.equal(
		(
			await post("https://unrelated.invalid", {
				v: 1,
				type: "signal",
				answer: "x",
			})
		).status,
		403,
	);
	assert.equal(
		(await post(s.base.SHOWBASE_WEB_ORIGIN, { v: 1, type: "command" })).status,
		400,
	);
	assert.equal(
		await s.run("scripts/manage-device.mjs", s.base, ["revoke", dev.id]).done,
		0,
	);
	assert.equal(
		(
			await post(s.base.SHOWBASE_WEB_ORIGIN, {
				v: 1,
				type: "signal",
				answer: "x",
			})
		).status,
		403,
	);
});
