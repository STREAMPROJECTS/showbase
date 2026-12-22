import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as pathJoin } from "node:path";
import { randomUUID } from "node:crypto";
import { Participants } from "../apps/host-cli/participants.js";
import { Room, secret } from "../packages/host-runtime/index.js";
import { counter } from "../games/test-game/index.js";
import type { Role, Command, Join } from "../packages/protocol/index.js";

const cleanup: (() => void)[] = [];
afterEach(() => {
	while (cleanup.length) cleanup.pop()?.();
});
function fixture() {
	const dir = mkdtempSync(pathJoin(tmpdir(), "showbase-unit-"));
	const path = pathJoin(dir, "room.sqlite");
	let room = new Room(path, counter);
	cleanup.push(() => {
		room.close();
		rmSync(dir, { recursive: true });
	});
	const join = (role: Role): Join => ({
		v: 1,
		type: "join",
		name: role,
		room: room.code,
		role,
		proof: secret(),
		resume: false,
		...(["player", "spectator"].includes(role)
			? {}
			: { invite: room.invite(role as "owner" | "admin" | "overlay") }),
	});
	const cmd = (kind: string, expectedRevision: number): Command => ({
		v: 1,
		type: "command",
		room: room.code,
		id: randomUUID(),
		kind,
		expectedRevision,
		payload: {},
	});
	return {
		get room() {
			return room;
		},
		join,
		cmd,
		path,
		restart() {
			room.close();
			room = new Room(path, counter);
		},
	};
}
describe("room transactions and projections", () => {
	it("protects staff slots and only recycles disconnected guests beyond their reconnect window", () => {
		const room = new Room(":memory:", counter, 1);
		try {
			const join = (role: Role): Join => ({
				v: 1,
				type: "join",
				name: role,
				role,
				room: room.code,
				resume: false,
				proof: secret(),
			});
			const request = join("player");
			const actor = room.attach(request);
			room.attach({ ...join("owner"), invite: room.invite("owner") });
			expect(() => room.attach(join("player"))).toThrow("ROOM_FULL");
			room.detach(actor.id);
			expect(() => room.attach(join("player"))).toThrow("ROOM_FULL");
			expect(room.attach({ ...request, resume: true })).toEqual(actor);
			room.detach(actor.id);
			room.db
				.prepare("UPDATE departures SET since=0 WHERE session=?")
				.run(actor.id);
			const visitor = room.attach(join("spectator"));
			expect(() => room.attach({ ...request, resume: true })).toThrow(
				"ROOM_FULL",
			);
			room.detach(visitor.id);
			room.db
				.prepare("UPDATE departures SET since=0 WHERE session=?")
				.run(visitor.id);
			expect(room.attach({ ...request, resume: true })).toEqual(actor);
			// The organizer opens and closes the host screen again and again: each window is a new
			// session, and a closed one never locks the organizer out.
			for (let i = 0; i < 10; i++) {
				const screen = room.attach({ ...join("owner"), invite: room.invite("owner") });
				room.detach(screen.id);
			}
			const open = [1, 2, 3].map(() => room.attach({ ...join("owner"), invite: room.invite("owner") }));
			expect(open).toHaveLength(3);
			expect(() => room.attach({ ...join("owner"), invite: room.invite("owner") })).toThrow("ROOM_FULL");
		} finally {
			room.close();
		}
	});
	it("revokes only the selected guest identity, retaining its saved record", () => {
		const f = fixture(),
			req = f.join("player"),
			guest = f.room.attach(req),
			owner = f.room.attach(f.join("owner"));
		expect(f.room.removeGuest(owner.id)).toBe(false);
		expect(f.room.removeGuest(guest.id)).toBe(true);
		f.restart();
		expect(() => f.room.attach({ ...req, resume: true })).toThrow("FORBIDDEN");
		expect(
			f.room.db.prepare("select private from sessions where id=?").get(guest.id)
				?.private,
		).toBe(JSON.stringify(guest.privateData));
	});
	it("binds single-use expiring invites and proofs to role and room", () => {
		const f = fixture(),
			req = f.join("admin");
		const original = f.room.attach(req);
		expect(f.room.attach({ ...req, resume: true })).toEqual(original);
		expect(() => f.room.attach({ ...req, proof: secret() })).toThrow(
			"FORBIDDEN",
		);
		expect(() => f.room.attach({ ...req, role: "owner" })).toThrow("FORBIDDEN");
		expect(() =>
			f.room.attach({
				...req,
				room: "00000001" === f.room.code ? "00000002" : "00000001",
			}),
		).toThrow("ROOM_NOT_FOUND");
		expect(() => f.room.attach({ ...f.join("player"), resume: true })).toThrow(
			"UNAUTHENTICATED",
		);
		expect(() =>
			f.room.attach({
				...req,
				proof: secret(),
				invite: f.room.invite("admin", -1000),
			}),
		).toThrow("FORBIDDEN");
	});
	it("takes the controls back from an operator who has closed the page", () => {
		const f = fixture(), peers = new Participants(f.room), req = f.join("admin");
		const said: string[] = [];
		const client = { deliver: () => {}, drop: (code: string) => said.push(code) };
		peers.attach("a", req, client);
		const [there] = peers.operators();
		expect(there).toMatchObject({ role: "admin", online: true });
		peers.detach("a");
		expect(peers.operators()).toEqual([{ ...there, online: false }]);
		expect(peers.kick(there?.id ?? "")).toBe(true);
		expect(peers.operators()).toEqual([]);
		peers.attach("b", { ...req, resume: true }, client);
		expect(said).toEqual(["FORBIDDEN"]);
		expect(peers.kick("nobody")).toBe(false);
	});
	it("lets several operators in by links of their own, and a withdrawn one never comes back", () => {
		const f = fixture();
		const links = Array.from({ length: 5 }, () => f.room.invite("admin"));
		const enter = (invite: string) => {
			// A request of its own: f.join("admin") would issue one more link and push the oldest out.
			const req: Join = { ...f.join("owner"), role: "admin", invite };
			return { req, actor: f.room.attach(req) };
		};
		// The four latest unused links work; the oldest one has been replaced.
		expect(() => enter(links[0] as string)).toThrow("FORBIDDEN");
		const first = enter(links[1] as string);
		const second = enter(links[4] as string);
		// One link is for one person.
		expect(() => enter(links[1] as string)).toThrow("FORBIDDEN");
		expect(f.room.removeGuest(first.actor.id)).toBe(true);
		expect(() => f.room.attach({ ...first.req, resume: true })).toThrow("FORBIDDEN");
		expect(() => f.room.apply(first.actor, f.cmd("start", 0))).toThrow();
		f.room.apply(second.actor, f.cmd("start", 0));
		// Who has closed the page still holds the link: listed until the organizer takes it back.
		f.room.detach(second.actor.id);
		expect(f.room.operators()).toEqual([{ id: second.actor.id, name: "owner", role: "admin" }]);
		// The organizer is not a guest of the room.
		const owner = f.room.attach(f.join("owner"));
		expect(f.room.removeGuest(owner.id)).toBe(false);
	});
	it("keeps local invites and resume proofs separate from relay credentials", () => {
		const f = fixture(),
			remote = f.join("owner");
		const local = {
			...remote,
			invite: f.room.invite("owner", 300000, "local"),
			proof: secret(),
		};
		expect(() => f.room.attach(local)).toThrow("FORBIDDEN");
		expect(() => f.room.attach(remote, "local")).toThrow("FORBIDDEN");
		const localActor = f.room.attach(local, "local");
		const remoteActor = f.room.attach(remote);
		expect(localActor.id).not.toBe(remoteActor.id);
		f.restart();
		expect(f.room.attach({ ...local, resume: true }, "local").id).toBe(
			localActor.id,
		);
		expect(() => f.room.attach({ ...local, resume: true })).toThrow(
			"UNAUTHENTICATED",
		);
		expect(() => f.room.attach({ ...remote, resume: true }, "local")).toThrow(
			"UNAUTHENTICATED",
		);
	});
	it("keeps private values out of all other serialized projections", () => {
		const f = fixture(),
			a = f.room.attach(f.join("player"));
		expect(f.room.snapshot(a).view.personal).toBe(a.privateData);
		for (const role of [
			"owner",
			"admin",
			"player",
			"spectator",
			"overlay",
		] as const) {
			const b = f.room.attach(f.join(role));
			expect(JSON.stringify(f.room.snapshot(b))).not.toContain(a.privateData);
		}
	});
	it("denies actions by role, phase, schema, room, version and revision", () => {
		const f = fixture(),
			owner = f.room.attach(f.join("owner")),
			player = f.room.attach(f.join("player"));
		for (const role of ["spectator", "overlay", "player"] as const)
			expect(() =>
				f.room.apply(f.room.attach(f.join(role)), f.cmd("start", 0)),
			).toThrow("FORBIDDEN");
		const inc = f.cmd("increment", 0);
		expect(() => f.room.apply(player, inc)).toThrow("INVALID_PHASE");
		expect(() => f.room.apply(player, { ...inc, payload: { by: 5 } })).toThrow(
			"INVALID_PAYLOAD",
		);
		expect(() =>
			f.room.apply(player, { ...inc, role: "owner" } as Command),
		).toThrow("INVALID_PAYLOAD");
		expect(() =>
			f.room.apply(player, { ...inc, v: 2 } as unknown as Command),
		).toThrow("VERSION_MISMATCH");
		expect(() =>
			f.room.apply(player, {
				...inc,
				room: f.room.code === "DEADBEEF" ? "FEEDBEEF" : "DEADBEEF",
			}),
		).toThrow("ROOM_NOT_FOUND");
		expect(f.room.snapshot(owner).revision).toBe(0);
		f.room.apply(owner, f.cmd("start", 0));
		expect(() => f.room.apply(player, inc)).toThrow("REVISION_CONFLICT");
		expect(() =>
			f.room.apply(f.room.attach(f.join("admin")), f.cmd("finish", 1)),
		).toThrow("FORBIDDEN");
		expect(f.room.apply(owner, f.cmd("finish", 1)).revision).toBe(2);
	});
	it("retains the last receipt and refuses fresh commands after the revision limit", () => {
		const f = fixture();
		const playerRequest = f.join("player");
		const player = f.room.attach(playerRequest);
		const owner = f.room.attach(f.join("owner"));
		f.room.apply(owner, f.cmd("start", 0));
		f.room.db.exec("UPDATE room SET revision=99999 WHERE id=1");
		const last = f.cmd("increment", 99999);
		expect(f.room.apply(player, last)).toEqual({
			revision: 100000,
			changed: true,
		});
		f.restart();
		const restored = f.room.attach({ ...playerRequest, resume: true });
		expect(f.room.apply(restored, last)).toEqual({
			revision: 100000,
			changed: false,
		});
		expect(() => f.room.apply(restored, f.cmd("increment", 100000))).toThrow(
			"ROOM_LIMIT",
		);
		expect(f.room.snapshot(restored).view.score).toBe(1);
	});
	it("the organizer opens the screen and the scene as often as the evening needs", () => {
		const f = fixture();
		// The room used to refuse the 129th opening of one role. Every one is written to the disk, and a rented disk is slow.
		for (let i = 0; i < 130; i++) f.room.detach(f.room.attach(f.join("overlay")).id);
		expect(f.room.attach(f.join("overlay")).role).toBe("overlay");
	}, 60000);
	it("atomic rollback on storage failure leaves command retryable", () => {
		const f = fixture(),
			owner = f.room.attach(f.join("owner")),
			start = f.cmd("start", 0);
		f.room.db.exec(
			"CREATE TRIGGER fail BEFORE INSERT ON receipts BEGIN SELECT RAISE(ABORT,'injected write failure'); END",
		);
		expect(() => f.room.apply(owner, start)).toThrow("injected write failure");
		expect(f.room.snapshot(owner).revision).toBe(0);
		f.room.db.exec("DROP TRIGGER fail");
		expect(f.room.apply(owner, start)).toEqual({ revision: 1, changed: true });
	});
	it("restores command receipts, code and private session after reopening the database", () => {
		const f = fixture(),
			req = f.join("player"),
			p = f.room.attach(req),
			owner = f.room.attach(f.join("owner"));
		f.room.apply(owner, f.cmd("start", 0));
		const inc = f.cmd("increment", 1),
			conflict = f.cmd("increment", 1);
		expect(f.room.apply(p, inc).changed).toBe(true);
		expect(f.room.apply(p, inc).changed).toBe(false);
		expect(() => f.room.apply(p, conflict)).toThrow("REVISION_CONFLICT");
		f.restart();
		const restored = f.room.attach({ ...req, resume: true });
		expect(restored).toEqual(p);
		expect(f.room.code).toBe(req.room);
		expect(f.room.apply(restored, inc)).toEqual({
			revision: 2,
			changed: false,
		});
		expect(() =>
			f.room.apply(restored, { ...inc, expectedRevision: 2 }),
		).toThrow("COMMAND_ID_CONFLICT");
		expect(f.room.snapshot(restored).view.score).toBe(1);
	});
	it("refuses an incompatible game version or database schema without resetting the room", () => {
		const f = fixture(),
			owner = f.room.attach(f.join("owner"));
		f.room.apply(owner, f.cmd("start", 0));
		expect(
			() =>
				new Room(f.path, {
					...counter,
					manifest: { ...counter.manifest, version: "9.0.0" },
				}),
		).toThrow("VERSION_MISMATCH");
		f.room.db.exec("PRAGMA user_version=9");
		expect(() => new Room(f.path, counter)).toThrow("VERSION_MISMATCH");
		expect(f.room.snapshot(owner).revision).toBe(1);
	});
});
