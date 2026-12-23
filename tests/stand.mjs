import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { constants, setPriority, tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { randomBytes, randomInt } from "node:crypto";
import { createServer as http } from "node:http";
import { WebSocket } from "ws";
import { address, cloudflare, hostEnv, wrangler } from "./cloudflare.mjs";
// GitHub starts everything on Windows below the ordinary priority, and a room there went without the processor for six
// seconds at a time. A person's computer starts the program as an ordinary one (docs/adr/0044-short-silence.md).
if (process.env.CI && process.platform === "win32") setPriority(process.pid, constants.priority.PRIORITY_NORMAL);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/**
 * A free port that stays free until its owner starts. The system itself gives ports above 32767 to outgoing
 * connections, and one of those took a port between the look and the start.
 */
export async function freePort() {
	for (let tries = 0; ; tries++) {
		const port = randomInt(20000, 32000);
		const s = createServer().listen(port, "127.0.0.1");
		try {
			await once(s, "listening");
		} catch (error) {
			if (tries > 50) throw error;
			continue;
		}
		await new Promise((r) => s.close(r));
		return port;
	}
}
// `within` runs the process somewhere else, e.g. in a network namespace of a field stand.
export function processFor(entry, env, args = [], within = []) {
	const [program, ...line] = [...within, process.execPath, entry, ...args];
	const child = spawn(program, line, {
		env,
		stdio: ["ignore", "pipe", "pipe", "ipc"],
		windowsHide: true,
	});
	const events = [];
	const started = Date.now();
	let tail = "";
	child.stdout.on("data", (data) => {
		tail += data;
		const lines = tail.split("\n");
		tail = lines.pop();
		for (const line of lines) {
			try {
				events.push(JSON.parse(line));
			} catch {
				/* Non-event CLI output */
			}
		}
	});
	let errors = "";
	child.stderr.on("data", (s) => {
		errors = (errors + s).slice(-2000);
	});
	const done = once(child, "exit").then(([code]) => code);
	// A program may be over before its last words are read.
	let silent = false;
	child.once("close", () => { silent = true; });
	return {
		child,
		done,
		events,
		async ready(event) {
			// A rented computer with a dozen browsers on it starts a program slowly; that says nothing about the product.
			const deadline = Date.now() + 30000;
			while (!events.some((e) => e.event === event)) {
				if (silent || Date.now() > deadline)
					throw Error(`${entry} failed to reach ${event}: ${errors}`);
				await sleep(20);
			}
			return events.find((e) => e.event === event);
		},
		async stats() {
			const p = once(child, "message", { signal: AbortSignal.timeout(15000) });
			child.send("metrics");
			return (await p)[0];
		},
		async stop() {
			if (child.exitCode === null && !child.signalCode) child.kill();
			await done;
		},
		started,
	};
}
export async function stand(options = {}) {
	const dir = await mkdtemp(join(tmpdir(), "showbase-net-")),
		port = await freePort();
	// The same checks with the server of the public site: it serves no pages, so they come from here.
	const real = wrangler && !options.SHOWBASE_RELAY_ORIGIN ? { port: await freePort() } : undefined;
	const base = {
		...process.env,
		SHOWBASE_TRANSPORT: "protected",
		SHOWBASE_PUBLIC_LISTING: "no",
		SHOWBASE_DIRECTORY_JWT_FILE: "",
		SHOWBASE_REGISTRY_DIR: dir,
		SHOWBASE_DATA: dir,
		SHOWBASE_PORT: String(port),
		SHOWBASE_WEB_ORIGIN: `http://127.0.0.1:${port}`,
		SHOWBASE_RELAY_ORIGIN: `ws://127.0.0.1:${port}`,
		SHOWBASE_RELAY_ONLY: "0",
		SHOWBASE_LOCAL_PORT: "0",
		...(real ? { SHOWBASE_RELAY_ORIGIN: address(real.port), ...hostEnv(dir) } : {}),
		...options,
	};
	delete base.SHOWBASE_STUN;
	delete base.SHOWBASE_TURN_HOST;
	delete base.SHOWBASE_TURN_REST_SECRET;
	delete base.SHOWBASE_TURN_ONLY;
	const procs = [],
		sockets = new Set();
	function run(entry, env = base, args = []) {
		const proc = processFor(entry, env, args);
		procs.push(proc);
		return proc;
	}
	async function setup(name) {
		const env = { ...base, SHOWBASE_DATA: join(dir, name) };
		const init = run("scripts/setup.mjs", env);
		assert.equal(await init.done, 0);
		return { env, id: (await init.ready("device_enrolled")).id };
	}
	async function host(device, entry = "dist/apps/host-cli/main.js") {
		const p = run(entry, device.env);
		await p.ready("invites_ready");
		const links = JSON.parse(
			await readFile(join(device.env.SHOWBASE_DATA, "invites.json"), "utf8"),
		);
		return {
			...p,
			links,
			code: new URL(links.player).searchParams.get("room"),
		};
	}
	async function relay() {
		if (real) {
			if (real.server) await real.server.start();
			else {
				const { site } = await import("../dist/apps/web/serve.js");
				real.pages = http(site(`127.0.0.1:${port}`, base.SHOWBASE_RELAY_ORIGIN)).listen(port, "127.0.0.1");
				await once(real.pages, "listening");
				real.server = await cloudflare({ dir, site: base.SHOWBASE_WEB_ORIGIN, port: real.port });
			}
			return { stop: real.server.stop, asked: real.server.asked, withdraw: real.server.withdraw, stats: () => assert.fail("The Workers runtime does not count its lines for a test") };
		}
		const p = run("dist/apps/relay/main.js");
		await p.ready("relay_ready");
		return p;
	}
	async function wire(path = "/room", opts = {}) {
		const ws = new WebSocket((real ? `ws://127.0.0.1:${real.server.door()}` : base.SHOWBASE_RELAY_ORIGIN) + path, {
			...(path.split("?")[0] === "/room" ? { origin: base.SHOWBASE_WEB_ORIGIN } : {}),
			...opts,
		});
		sockets.add(ws);
		ws.once("close", () => sockets.delete(ws));
		return await openWire(ws);
	}
	async function enter(h, role = "player", saved, name = "Player") {
		const req = saved ?? {
			v: 1,
			type: "join",
			room: h.code,
			role,
			name,
			proof: randomBytes(32).toString("hex"),
			resume: false,
			...(["player", "spectator"].includes(role)
				? {}
				: { invite: new URL(h.links[role]).hash.slice(1) }),
		};
		const c = await wire(real ? `/room?room=${h.code}` : "/room");
		c.send({ ...req, resume: Boolean(saved) });
		const challenge = (await c.next()).m;
		assert.equal(challenge.type, "grant");
		c.send(challenge);
		const snap = (await c.next()).m;
		assert.equal(snap.type, "snapshot");
		return { ...c, req, snap };
	}
	async function close() {
		for (const ws of sockets) ws.terminate();
		await Promise.all(procs.map((p) => p.stop()));
		await real?.server?.close();
		real?.pages?.closeAllConnections();
		real?.pages?.close();
		await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
	}
	/** Where the server itself listens, and its address for a Host whose provider stands at this port. */
	const door = () => real?.server.door() ?? port;
	const through = async (provider) => (await real?.server.through(provider)) ?? `ws://127.0.0.1:${provider}`;
	return { dir, base, run, setup, host, relay, wire, enter, close, door, through };
}
export async function openWire(ws) {
	const queue = [];
	let waiter, closed, lastFrame = "none";
	ws.once("close", (code) => {
		closed = Error(`wire closed (code=${code}, last=${lastFrame})`);
		waiter?.fail(closed);
	});
	ws.on("message", (raw) => {
		const frame = { m: JSON.parse(raw), time: performance.now() };
		lastFrame = frame.m.type;
		if (waiter) waiter.receive(frame);
		else queue.push(frame);
	});
	await once(ws, "open");
	return {
		ws,
		queue,
		send: (m) => ws.send(JSON.stringify(m)),
		async next() {
			if (queue.length) return queue.shift();
			if (closed) throw closed;
			assert.ok(!waiter);
			return new Promise((resolve, reject) => {
				const timer = setTimeout(() => {
					waiter = undefined;
					reject(Error(`frame timeout (readyState=${ws.readyState}, last=${lastFrame})`));
				}, 5000);
				const finish = (callback) => (value) => {
					clearTimeout(timer);
					waiter = undefined;
					callback(value);
				};
				waiter = { receive: finish(resolve), fail: finish(reject) };
			});
		},
	};
}

/** A quiet tone as a WAV file: a sound for a pack. */
export function tone(seconds) {
	const rate = 8000;
	const samples = Math.round(rate * seconds);
	const wav = Buffer.alloc(44 + samples * 2);
	wav.write("RIFF", 0);
	wav.writeUInt32LE(36 + samples * 2, 4);
	wav.write("WAVEfmt ", 8);
	for (const [at, size, value] of [[16, 4, 16], [20, 2, 1], [22, 2, 1], [24, 4, rate], [28, 4, rate * 2], [32, 2, 2], [34, 2, 16]])
		wav.writeUIntLE(value, at, size);
	wav.write("data", 36);
	wav.writeUInt32LE(samples * 2, 40);
	for (let i = 0; i < samples; i++) wav.writeInt16LE(Math.round(Math.sin(i / 3) * 900), 44 + i * 2);
	return wav;
}
