import { describe, expect, it } from "vitest";
import { update } from "../apps/host-cli/updates.js";
import { readReply, type Snapshot } from "../apps/web/frames.js";

const first: Snapshot = {
	v: 1,
	type: "snapshot",
	room: "ABC123",
	role: "player",
	name: "Alice",
	game: "test",
	gameVersion: "1",
	revision: 1,
	view: { score: 0, privateValue: "private-to-alice", label: "retired" },
};
describe("recipient projections", () => {
	it("applies changed and removed fields without repeating the private value", () => {
		const next = {
			...first,
			revision: 2,
			view: { score: 1, privateValue: "private-to-alice" },
		};
		const wire = JSON.stringify(update(first, next));
		expect(JSON.parse(wire)).toMatchObject({
			type: "delta",
			set: { score: 1 },
			unset: ["label"],
		});
		expect(wire).not.toContain("private-to-alice");
		expect(readReply(wire, first)).toEqual(next);
		expect(first.view.score).toBe(0);
		expect(() => readReply(wire, { ...first, revision: 2 })).toThrow("RESYNC");
		expect(() => readReply(wire, { ...first, room: "OTHER1" })).toThrow(
			"RESYNC",
		);
	});
	it("uses a full view when a patch is larger or revisions are discontinuous", () => {
		const many = Object.fromEntries(
			Array.from({ length: 80 }, (_, i) => [`oldField${i}`, i]),
		);
		const next = { ...first, revision: 2, view: {} };
		expect(update({ ...first, view: many }, next)).toEqual(next);
		const jump = { ...first, revision: 7 };
		expect(update(first, jump)).toEqual(jump);
	});
});
