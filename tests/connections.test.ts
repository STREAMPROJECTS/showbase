import { createSocket } from "node:dgram";
import { afterEach, expect, test } from "vitest";
import { Connections, reachable } from "../apps/host-cli/connections.js";
import { bindingRequest, mappedPort, networkKind } from "../apps/host-cli/network-check.js";
import { FreezeWatch } from "../apps/host-cli/freeze.js";
// @ts-expect-error: plain modules without types
import { readiness } from "../apps/desktop/readiness.mjs";
// @ts-expect-error: plain modules without types
import { answer } from "./field/stun.mjs";

const anna = { id: "a", name: "Анна", role: "player" };
const boris = { id: "b", name: "Борис", role: "player" };

test("the organizer sees how a guest is connected, and why another one is not", () => {
	let now = 0;
	const list = new Connections(() => now);
	list.trying(anna);
	expect(list.waiting()).toEqual([{ id: "a", name: "Анна", role: "player", state: "connecting", drops: 0, minutes: 0 }]);
	list.online(anna, "direct", () => 43);
	expect(list.waiting()).toEqual([]);
	expect(list.line("a")).toEqual({ path: "direct", rtt: 40, drops: 0 });

	now = 61_000;
	list.trying(boris);
	list.failed(boris, "network");
	expect(list.waiting()).toMatchObject([{ id: "b", state: "failed", reason: "network", minutes: 0 }]);
	now = 200_000;
	expect(list.waiting()).toMatchObject([{ id: "b", minutes: 2 }]);

	// A break is counted once and survives the reconnection.
	list.lost("a");
	expect(list.line("a")).toBeUndefined();
	expect(list.waiting().map((guest) => guest.id)).toEqual(["a", "b"]);
	list.trying(anna);
	list.online(anna, "direct");
	expect(list.line("a")).toEqual({ path: "direct", drops: 1 });
});

test("a second page of somebody who is connected does not turn them into a failure", () => {
	const list = new Connections();
	list.online(anna, "direct");
	list.trying(anna);
	list.failed(anna, "silent");
	expect(list.line("a")).toMatchObject({ path: "direct" });
	expect(list.waiting()).toEqual([]);
});

test("an attempt that was closed leaves no trace, a failure is forgotten after a quarter of an hour", () => {
	let now = 0;
	const list = new Connections(() => now);
	list.trying(anna);
	list.lost("a");
	expect(list.waiting()).toEqual([]);
	list.trying(boris);
	list.failed(boris, "player");
	now = 15 * 60_000 + 1;
	expect(list.waiting()).toEqual([]);
});

test("the list stays short however many strangers knock", () => {
	const list = new Connections();
	for (let i = 0; i < 2500; i++) list.failed({ id: `x${i}`, name: "Гость", role: "player" }, "network");
	expect(list.waiting()).toHaveLength(50);
});

test("an address is reachable only when the internet can see it", () => {
	const line = (address: string, type: string) => `a=candidate:1 1 UDP 1 ${address} 5000 typ ${type}\r\n`;
	expect(reachable(line("192.168.1.5", "host") + line("10.0.0.2", "host") + line("100.72.1.1", "host"))).toBe(false);
	expect(reachable(line("3f1c.local", "host"))).toBe(false);
	expect(reachable(line("fe80::1", "host") + line("fd00::1", "host"))).toBe(false);
	expect(reachable(line("2001:db8::1", "host"))).toBe(true);
	expect(reachable(line("192.168.1.5", "host") + line("203.0.113.9", "srflx"))).toBe(true);
	expect(reachable("")).toBe(false);
});

const sockets: { close(): void }[] = [];
afterEach(() => {
	for (const socket of sockets.splice(0)) socket.close();
});
/** A STUN server whose view of the public port can be changed, as a strict router would. */
async function responder(shift = 0, silent = false) {
	const socket = createSocket("udp4");
	sockets.push(socket);
	socket.on("message", (message, peer) => {
		if (!silent) socket.send(answer(message, { ...peer, port: peer.port + shift }), peer.port, peer.address);
	});
	await new Promise<void>((ready) => socket.bind(0, "127.0.0.1", ready));
	return socket.address().port;
}
test("the organizer's network is told by the ports a STUN server sees", async () => {
	expect(await networkKind("127.0.0.1", [await responder(), await responder()], 900)).toBe("open");
	expect(await networkKind("127.0.0.1", [await responder(), await responder(7)], 900)).toBe("strict");
	const [one, two] = await Promise.all([
		networkKind("127.0.0.1", [await responder(), await responder(0, true)], 400),
		networkKind("127.0.0.1", [await responder(0, true), await responder(0, true)], 400),
	]);
	expect(one).toBe("unknown");
	expect(two).toBe("blocked");
});
test("somebody else's answer is not taken for the port", () => {
	const id = Buffer.alloc(12, 1);
	const reply = answer(bindingRequest(id), { family: "IPv4", address: "203.0.113.9", port: 40000 });
	expect(mappedPort(reply, id)).toBe(40000);
	expect(mappedPort(reply, Buffer.alloc(12, 2))).toBeUndefined();
	expect(mappedPort(reply.subarray(0, 10), id)).toBeUndefined();
});

const calm = {
	publicRoom: true, online: true, site: "ok", link: "ok", network: "open", participants: [{ role: "player", rtt: 20, drops: 0 }], waiting: [],
	screens: { owner: 1, overlay: 1 }, ready: null, overlay: true, freeBytes: 50 * 1024 ** 3,
};
const states = (facts: object) =>
	Object.fromEntries((readiness({ ...calm, ...facts }) as { id: string; status: string }[]).map((item) => [item.id, item.status]));
test("readiness: a calm evening has nothing to say against the start", () => {
	expect(states({})).toEqual({ screen: "ok", site: "ok", network: "ok", players: "ok", scene: "ok" });
});
test("readiness names what stops players or spoils the game", () => {
	expect(states({ online: false }).site).toBe("fail");
	expect(states({ site: "down" }).site).toBe("fail");
	expect(states({ link: "missing" }).site).toBe("warn");
	// Such networks no longer keep anybody out: the server carries the game.
	expect(states({ network: "strict" }).network).toBe("info");
	expect(states({ network: "blocked" }).network).toBe("info");
	expect(states({ frozen: true }).network).toBe("info");
	expect(states({ ready: { ok: false, text: "Пак не выбран." } }).game).toBe("fail");
	expect(states({ screens: { owner: 0, overlay: 0 } })).toMatchObject({ screen: "warn", scene: "info" });
	expect(states({ waiting: [{ state: "failed" }] }).players).toBe("warn");
	expect(states({ participants: [{ role: "player", rtt: 400, drops: 0 }] }).players).toBe("warn");
	expect(states({ participants: [{ role: "player", rtt: 20, drops: 3 }] }).players).toBe("warn");
	expect(states({ participants: [] }).players).toBe("info");
	expect(states({ freeBytes: 1000 }).disk).toBe("warn");
	// A lobby on this computer only asks nothing of the internet.
	expect(states({ publicRoom: false, online: false, network: undefined })).toEqual({ screen: "ok", site: "info", players: "ok", scene: "ok" });
});
test("a provider that freezes the line is told from a dead Wi-Fi and an ordinary break", () => {
	const line = (watch: FreezeWatch, start: number, frames: number, silently = true) => {
		watch.opened(start);
		for (let i = 0; i < frames; i++) watch.heard(60);
		watch.lost(silently, start + 60000);
		return start + 60000;
	};
	const frozen = new FreezeWatch();
	expect(frozen.frozen).toBe(false);
	let at = line(frozen, 100000, 20);
	expect(frozen.frozen).toBe(true);
	// Another one keeps it; an evening without a break ends it.
	at = line(frozen, at + 500, 20);
	expect(frozen.frozen).toBe(true);
	frozen.opened(at + 500);
	// Ten quiet minutes prove nothing: so little still fits through such a provider. Half an hour does.
	for (let i = 0; i < 130; i++) frozen.heard(14, true);
	expect(frozen.frozen).toBe(true);
	for (let i = 0; i < 260; i++) frozen.heard(14, true);
	expect(frozen.frozen).toBe(false);

	// A line that has carried the game out is an ordinary one, also when little came back. Only an answer proves it:
	// what went into a frozen line waits in this computer.
	const busy = new FreezeWatch();
	const show = (start: number, answered: boolean) => {
		busy.opened(start);
		busy.heard(60, false, start);
		for (let i = 0; i < 100; i++) busy.sent(1000, start + 1000);
		busy.heard(60, false, start + 1100);
		if (answered) busy.heard(60, false, start + 9000);
		busy.lost(true, start + 60000);
		return start + 60000;
	};
	at = show(100000, true);
	expect(busy.frozen).toBe(false);
	show(at + 500, false);
	expect(busy.frozen).toBe(true);

	// The network was away: the next line opened only after a while.
	const wifi = new FreezeWatch();
	at = line(wifi, 100000, 20);
	wifi.opened(at + 20000);
	expect(wifi.frozen).toBe(false);
	// The server closed the line itself.
	const closed = new FreezeWatch();
	at = line(closed, 100000, 20, false);
	at = line(closed, at + 500, 20, false);
	expect(closed.frozen).toBe(false);
	// A long line that died was an ordinary one.
	const long = new FreezeWatch();
	line(long, 100000, 500);
	expect(long.frozen).toBe(false);
});
test("a program on short lines remembers its provider whatever ends them", () => {
	const watch = new FreezeWatch();
	watch.opened(1000000);
	watch.heard(200, false, 1000000);
	watch.lost(true, 1020000);
	expect(watch.frozen).toBe(true);
	// The server was busy with the old line for a while, or the Wi-Fi was away.
	for (const [silently, at] of [[false, 1025000], [true, 1200000]] as const) {
		watch.opened(at);
		watch.lost(silently, at + 60000, true);
		watch.opened(at + 90000);
		expect(watch.frozen).toBe(true);
	}
	watch.healthy();
	expect(watch.frozen).toBe(false);
});
