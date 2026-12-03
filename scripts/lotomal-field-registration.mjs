import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { WebSocket } from "ws";
import { openWire } from "../tests/stand.mjs";

// Runs only on the explicit --register-field path with a new disposable Host profile.
export async function verifyFieldRegistration({
	policy,
	account,
	enrollment,
	invite,
	readState,
}) {
	const site = "https://showbase-swart.vercel.app";
	const relay = "wss://showbase-relay.showbase-streamprojects.workers.dev";
	assert.equal(policy.site, site);
	assert.equal(policy.relay, relay);
	const cookies = new Map();
	async function api(path, body) {
		const response = await fetch(new URL(path, site), {
			method: body ? "POST" : "GET",
			redirect: "error",
			signal: AbortSignal.timeout(15000),
			headers: {
				Origin: site,
				Cookie: [...cookies.values()].join("; "),
				"Content-Type": "application/json",
			},
			body: body ? JSON.stringify(body) : undefined,
		});
		assert.equal(response.status, 200, path);
		for (const value of response.headers.getSetCookie()) {
			const pair = value.split(";", 1)[0];
			cookies.set(pair.split("=", 1)[0], pair);
		}
		return response.json();
	}
	async function unlisted() {
		const { lobbies } = await api("/api/lobbies");
		assert.ok(
			Array.isArray(lobbies) &&
				!lobbies.some((row) => row.code === enrollment.code),
			"Closed room must be absent from directory",
		);
	}
	await api("/api/login", account);
	let registrationAttempted = false,
		socket;
	try {
		await unlisted();
		registrationAttempted = true;
		await api("/api/device", { ...enrollment, revoke: false });
		const deadline = Date.now() + 60000;
		while (!(await readState()).online) {
			if (Date.now() >= deadline)
				throw Error("Device enrolled but Host did not register on WSS");
			await new Promise((resolve) => setTimeout(resolve, 1000));
		}
		const { devices } = await api("/api/devices");
		assert.ok(
			devices.some(
				(row) =>
					row.device === enrollment.device && row.code === enrollment.code,
			),
			"Expected own new registration",
		);
		await unlisted();
		const url = new URL(await invite());
		assert.equal(url.origin, site);
		assert.ok(url.searchParams.get("room") === enrollment.code, "Expected this private room");
		socket = new WebSocket(relay + "/room?room=" + enrollment.code, {
			origin: site,
			handshakeTimeout: 10000,
		});
		const client = await openWire(socket);
		client.send({
			v: 1,
			type: "join",
			room: enrollment.code,
			role: "player",
			name: "Pilot test",
			proof: randomBytes(32).toString("hex"),
			resume: false,
			invite: url.hash.slice(1),
		});
		const grant = (await client.next()).m;
		assert.equal(grant.type, "grant");
		client.send(grant);
		const frame = (await client.next()).m;
		assert.equal(frame.type, "snapshot");
		assert.equal(frame.role, "player");
		assert.equal(frame.game, "lotomal");
		assert.equal(frame.gameVersion, "0.1.1");
		await unlisted();
		const closed = once(socket, "close", {
			signal: AbortSignal.timeout(30000),
		});
		// Attach rejection handling immediately if the API request itself fails.
		closed.catch(() => {});
		await api("/api/device", { ...enrollment, revoke: true });
		assert.equal((await closed)[0], 4003);
		assert.ok(
			(await api("/api/devices")).devices.every(
				(row) => row.device !== enrollment.device,
			),
		);
		await unlisted();
		registrationAttempted = false;
		console.log(
			"PASS primary API enrolled this device; protected WSS player received lotomal@0.1.1; directory stayed unlisted; revocation closed socket 4003",
		);
	} finally {
		socket?.terminate();
		try {
			if (registrationAttempted)
				await api("/api/device", { ...enrollment, revoke: true });
		} finally {
			await api("/api/logout", {});
		}
	}
}
