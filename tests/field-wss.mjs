// Runs private Counter rooms only on the selected Showbase deployment.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { WebSocket } from "ws";
import { openWire, stand } from "./stand.mjs";

const [target = "preview", scenario] = process.argv.slice(2);
if (!["preview", "primary"].includes(target))
	throw Error("Select preview or primary");
const primary = target === "primary";
const site = primary
	? "https://showbase-swart.vercel.app"
	: "https://showbase-field-preview.vercel.app";
const relay = primary
	? "wss://showbase-relay.showbase-streamprojects.workers.dev"
	: "wss://showbase-field-relay.showbase-streamprojects.workers.dev";
const prefix = primary ? "SHOWBASE_PRIMARY_QA" : "SHOWBASE_FIELD";
if (
	scenario !== undefined &&
	!["--owners", "--legacy-owners", "--chrome"].includes(scenario)
)
	throw Error("Unknown scenario");
function credentials(prefix) {
	const email = process.env[`${prefix}_EMAIL`];
	const password = process.env[`${prefix}_PASSWORD`];
	if (!email || !password) throw Error("Dedicated test account required");
	delete process.env[`${prefix}_PASSWORD`];
	delete process.env[`${prefix}_EMAIL`];
	return { email, password };
}
const firstAccount = credentials(prefix);
const secondAccount = scenario?.endsWith("owners")
	? credentials(`${prefix}_SECOND`)
	: undefined;
if (secondAccount && firstAccount.email === secondAccount.email)
	throw Error("Two distinct test owners required");
async function round(account, beforeRevoke) {
	let cookies = "";
	async function api(path, body) {
		const res = await fetch(new URL(path, site), {
			method: body === undefined ? "GET" : "POST",
			redirect: "error",
			signal: AbortSignal.timeout(15000),
			headers: {
				Origin: site,
				Cookie: cookies,
				"Content-Type": "application/json",
			},
			body: JSON.stringify(body),
		});
		if (
			scenario === "--legacy-owners" &&
			path === "/api/devices" &&
			res.status === 404
		)
			return null;
		assert.equal(res.status, 200, path);
		const updated = res.headers.getSetCookie();
		if (updated.length)
			cookies = updated.map((c) => c.split(";")[0]).join("; ");
		return res.json();
	}
	await api("/api/login", account);
	const lab = await stand({
		SHOWBASE_WEB_ORIGIN: site,
		SHOWBASE_RELAY_ORIGIN: relay,
		SHOWBASE_ALLOW_GUEST_CODES: "no",
	});
	let registration, owner;
	try {
		await api("/api/library", { gameId: "showbase.test-game" });
		const device = await lab.setup("field");
		const host = await lab.host(device);
		const key = await readFile(
			join(device.env.SHOWBASE_DATA, "device.key"),
			"utf8",
		);
		const enrollment = {
			code: host.code,
			device: createHash("sha256").update(key.trim()).digest("hex"),
		};
		await api("/api/device", { ...enrollment, revoke: false });
		registration = enrollment;
		await host.ready("room_online");
		const local = new URL(host.links.local_owner);
		assert.equal(local.hostname, "127.0.0.1");
		if (scenario === "--chrome") {
			const { playInChrome } = await import("./fixtures/field-chrome.mjs");
			const invite = new URL(host.links.player);
			assert.equal(invite.origin, site);
			await playInChrome(local, invite, relay);
			await api("/api/devices", { device: enrollment.device });
			registration = undefined;
			return;
		}
		owner = await openWire(
			new WebSocket("ws://" + local.host + "/room", { origin: local.origin }),
		);
		const room = host.code;
		const joinRequest = (role, invite) => ({
			v: 1,
			type: "join",
			room,
			role,
			name: role,
			invite,
			proof: randomBytes(32).toString("hex"),
			resume: false,
		});
		owner.send(joinRequest("owner", local.hash.slice(1)));
		const first = (await owner.next()).m;
		assert.equal(first.type, "snapshot");
		const command = (kind, expectedRevision) => ({
			v: 1,
			type: "command",
			room,
			kind,
			expectedRevision,
			id: randomUUID(),
			payload: {},
		});
		owner.send(command("start", first.revision));
		assert.equal((await owner.next()).m.type, "ack");
		const invite = new URL(host.links.player);
		assert.equal(invite.origin, site);
		const identity = joinRequest("player", invite.hash.slice(1));
		async function connect(resume) {
			const client = await lab.wire("/room?room=" + room, {
				origin: site,
				handshakeTimeout: 10000,
			});
			client.send({ ...identity, resume });
			const grant = (await client.next()).m;
			assert.equal(grant.type, "grant");
			client.send(grant);
			const snap = (await client.next()).m;
			assert.equal(snap.type, "snapshot");
			return { client, snap };
		}
		const { client, snap } = await connect(false);
		const increment = command("increment", snap.revision);
		client.send(increment);
		const ack = (await client.next()).m;
		assert.equal(ack.type, "ack");
		assert.equal(ack.id, increment.id);
		assert.equal(ack.revision, snap.revision + 1);
		assert.equal((await client.next()).m.view.score, 1);
		const closed = once(client.ws, "close");
		client.ws.close();
		await closed;
		const recovered = await connect(true);
		assert.equal(recovered.snap.revision, ack.revision);
		assert.ok(recovered.snap.view.personal === snap.view.personal);
		recovered.client.send(increment);
		const repeated = (await recovered.client.next()).m;
		assert.equal(repeated.type, "ack");
		assert.equal(repeated.id, increment.id);
		assert.equal(repeated.revision, ack.revision);
		const afterReplay = once(recovered.client.ws, "close");
		recovered.client.ws.close();
		await afterReplay;
		const final = await connect(true);
		assert.equal(final.snap.revision, ack.revision);
		assert.equal(final.snap.view.score, 1);
		if (beforeRevoke) {
			const session = await api("/api/session");
			assert.ok(session.user?.id);
			await beforeRevoke({
				accountId: session.user.id,
				enrollment,
				devices: () => api("/api/devices"),
				async incrementAgain() {
					const next = command("increment", final.snap.revision);
					final.client.send(next);
					const reply = (await final.client.next()).m;
					assert.equal(reply.type, "ack");
					assert.equal(reply.id, next.id);
					assert.equal(reply.revision, final.snap.revision + 1);
					assert.equal((await final.client.next()).m.view.score, 2);
				},
			});
		}
		const revoked = once(final.client.ws, "close", {
			signal: AbortSignal.timeout(30000),
		});
		if (scenario === "--owners") {
			await api("/api/devices", { device: enrollment.device });
		} else {
			await api("/api/device", { ...enrollment, revoke: true });
		}
		const [closeCode] = await revoked;
		assert.equal(closeCode, 4003);
		registration = undefined;
		if (scenario === "--owners") {
			const inventory = await api("/api/devices");
			assert.ok(inventory.devices.every((d) => d.device !== enrollment.device));
			console.log("PASS owner device API removed the revoked registration");
		}
		console.log(
			`PASS public ${target} WSS, recovered score 1 at revision ${ack.revision}, duplicate ACK, revocation 4003`,
		);
	} finally {
		try {
			if (registration)
				await api("/api/device", { ...registration, revoke: true });
		} finally {
			owner?.ws.terminate();
			await lab.close();
			await api("/api/logout", {});
		}
	}
}
if (secondAccount) {
	await round(firstAccount, async (first) => {
		await round(secondAccount, async (second) => {
			assert.ok(first.accountId !== second.accountId);
			assert.ok(first.enrollment.code !== second.enrollment.code);
			for (const [own, other] of [
				[first, second],
				[second, first],
			]) {
				const inventory = await own.devices();
				if (inventory === null) {
					console.log(
						"NOT TESTED owner inventory over site: endpoint returned 404",
					);
					continue;
				}
				assert.ok(inventory.enabled);
				assert.ok(
					inventory.devices.some(
						(d) =>
							d.device === own.enrollment.device &&
							d.code === own.enrollment.code,
					),
				);
				assert.ok(
					inventory.devices.every((d) => d.device !== other.enrollment.device),
				);
				console.log(
					"PASS authenticated owner sees own registration only among two field devices",
				);
			}
		});
		await first.incrementAgain();
		console.log(
			"PASS second owner revoked their room; first owner's existing guest socket committed another move, revision 3, score 2",
		);
	});
} else {
	await round(firstAccount);
}
