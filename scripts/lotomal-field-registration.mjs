import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { WebSocket } from "ws";
import { openWire } from "../tests/stand.mjs";

// Runs only on the explicit --register-field path with a new disposable Host profile.
export async function verifyFieldRegistration({
	policy,
	api,
	playRound,
	enrollment,
	invite,
	readState,
}) {
	const site = "https://showbase-swart.vercel.app";
	const relay = "wss://showbase-relay.showbase-streamprojects.workers.dev";
	assert.equal(policy.site, site);
	assert.equal(policy.relay, relay);
	async function unlisted() {
		const { lobbies } = await api("/api/lobbies");
		assert.ok(
			Array.isArray(lobbies) &&
				!lobbies.some((row) => row.code === enrollment.code),
			"Closed room must be absent from directory",
		);
	}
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
		assert.ok(
			url.searchParams.get("room") === enrollment.code,
			"Expected this private room",
		);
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
		assert.equal(frame.gameVersion, "0.1.2");
		await unlisted();
		if (playRound) {
			const { verifyFieldLotomalRound } = await import(
				"../tests/fixtures/field-lotomal-round.mjs"
			);
			await verifyFieldLotomalRound({ invite });
			await unlisted();
		}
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
			"PASS primary API enrolled this device; protected WSS player received lotomal@0.1.2; directory stayed unlisted; revocation closed socket 4003",
		);
	} finally {
		socket?.terminate();
		if (registrationAttempted)
			await api("/api/device", { ...enrollment, revoke: true });
	}
}
