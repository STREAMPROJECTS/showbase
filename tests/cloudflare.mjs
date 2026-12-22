// The server of the public site as it is in life: deploy/cloudflare/worker.mjs on the Workers runtime, over TLS and
// under a name in workers.dev. Hosts and pages take their own way to such a name, and no other stand goes there.
// SHOWBASE_TEST_WRANGLER: the CLI entry of a local Wrangler, <wrangler>/bin/wrangler.js. Nothing leaves this computer.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { connect } from "node:net";
import { dirname, join, resolve } from "node:path";
import { createServer as tls } from "node:tls";
import { pathToFileURL } from "node:url";

export const wrangler = process.env.SHOWBASE_TEST_WRANGLER;
const name = "showbase-stand.workers.dev";
export const address = (port) => `wss://${name}:${port}`;
/** What a Chromium browser needs to find that name on this computer. */
export const browserArgs = wrangler ? [`--host-resolver-rules=MAP ${name} 127.0.0.1`, "--ignore-certificate-errors"] : [];
/** The same for a Host. */
export const hostEnv = (dir) => ({
	NODE_OPTIONS: `--import=${pathToFileURL(resolve("tests/fixtures/loopback-name.mjs")).href}`,
	NODE_EXTRA_CA_CERTS: join(dir, "cloudflare", "stand.pem"),
});
/** Every room brings a runtime of its own here: they open one after another. */
export const atOnce = (rooms) => (wrangler ? 1 : rooms);
export function openssl() {
	if (process.env.SHOWBASE_OPENSSL) return process.env.SHOWBASE_OPENSSL;
	if (process.platform !== "win32") return "openssl";
	const git = execFileSync("where.exe", ["git.exe"], { encoding: "utf8" }).split(/\r?\n/)[0];
	// Git Bash puts <git>/mingw64/bin first in the path, everything else <git>/cmd.
	return ["../usr/bin/openssl.exe", "../../usr/bin/openssl.exe"].map((path) => resolve(dirname(git), path)).find(existsSync) ?? "openssl";
}
const local = "127.0.0.1";
const listen = async (server, port = 0) => {
	server.listen(port, local);
	await once(server, "listening");
	return server.address().port;
};

/** `site`: the address of the pages; `port`: where the server listens. It may be stopped and started again. */
export async function cloudflare({ dir: room, site, port }) {
	const dir = join(room, "cloudflare");
	await mkdir(dir, { recursive: true });
	const key = join(dir, "stand.key"), cert = join(dir, "stand.pem"), request = join(dir, "openssl.cnf");
	await writeFile(request, "[req]\ndistinguished_name=dn\n[dn]\n");
	execFileSync(openssl(), ["req", "-x509", "-config", request, "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "1", "-subj", `/CN=${name}`, "-addext", `subjectAltName=DNS:${name}`], { stdio: "ignore" });
	// The database knows every room and every device of the stand, until a lobby is closed: its device is withdrawn then.
	const asked = [],
		withdrawn = new Set();
	const base = createServer(async (req, res) => {
		let body = "";
		for await (const part of req) body += part;
		asked.push(req.url);
		const room = req.method === "POST" && req.url === "/rest/v1/rpc/sb_gateway_room";
		res.writeHead(200, { "Content-Type": "application/json" }).end(room ? String(!withdrawn.has(JSON.parse(body).p_code)) : "[]");
	});
	const settings = JSON.parse(await readFile("deploy/cloudflare/wrangler.jsonc", "utf8"));
	const config = join(dir, "wrangler.json");
	await writeFile(config, JSON.stringify({
		...settings,
		name: "showbase-stand",
		main: resolve("deploy/cloudflare/worker.mjs"),
		vars: { SITE_ORIGIN: site, SUPABASE_URL: `http://${local}:${await listen(base)}` },
	}));
	let inner = 0;
	const lines = new Set();
	const pair = { key: await readFile(key), cert: await readFile(cert) };
	const fronts = [];
	/** TLS at this port, and plain words to the port behind it. */
	async function front(at, behind) {
		const server = tls(pair, (outside) => {
			const inside = connect(behind(), local);
			for (const [one, other] of [[outside, inside], [inside, outside]]) {
				lines.add(one);
				one.on("error", () => other.destroy());
				one.on("close", () => { lines.delete(one); other.destroy(); });
				one.pipe(other);
			}
		});
		server.on("tlsClientError", () => {});
		fronts.push(server);
		return await listen(server, at);
	}
	await front(port, () => inner);
	let proc, exited;
	async function start(tries = 3) {
		const free = createServer();
		inner = await listen(free);
		await new Promise((done) => free.close(done));
		let said = "";
		proc = spawn(process.execPath, [resolve(wrangler), "dev", "--local", "--ip", local, "--port", String(inner), "--config", config, "--persist-to", join(dir, "state")], {
			windowsHide: true, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32",
			env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" },
		});
		exited = once(proc, "exit");
		for (const stream of [proc.stdout, proc.stderr]) stream.on("data", (text) => { said = (said + text).slice(-2000); });
		for (const until = Date.now() + 60000; ; await new Promise((done) => setTimeout(done, 200))) {
			if (await fetch(`http://${local}:${inner}/health`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false)) break;
			// Between the choice of a free port and the start of the runtime a neighbour may take it.
			if (proc.exitCode !== null && tries > 1 && said.includes("Address already in use")) return start(tries - 1);
			assert.ok(proc.exitCode === null && Date.now() < until, `The Workers runtime did not start: ${said}`);
		}
	}
	async function stop() {
		if (proc && proc.exitCode === null && !proc.signalCode) {
			// Wrangler starts the runtime as a program of its own: both go.
			if (process.platform === "win32") execFileSync("taskkill.exe", ["/pid", String(proc.pid), "/t", "/f"], { stdio: "ignore", windowsHide: true });
			else process.kill(-proc.pid, "SIGKILL");
			await exited;
		}
		for (const line of lines) line.destroy();
	}
	await start();
	return {
		asked,
		withdraw: (code) => withdrawn.add(code),
		start: () => start(),
		stop,
		door: () => inner,
		/** The server's address for somebody whose line first goes through this port. */
		through: async (provider) => address(await front(0, () => provider)),
		async close() {
			await stop();
			base.closeAllConnections();
			await Promise.all([base, ...fronts].map((server) => new Promise((done) => server.close(done))));
		},
	};
}
