import { expect, it } from "vitest";
import { counter } from "../games/test-game/index.js";
import { Room, secret } from "../packages/host-runtime/index.js";
import type { Join } from "../packages/protocol/index.js";

it("guards code-only access while retaining independent expiring role links and authorized sessions", () => {
	const r = new Room(":memory:", counter, 32, false);
	const req = (role: Join["role"]): Join => ({
		v: 1,
		type: "join",
		room: r.code,
		name: "Guest",
		role,
		proof: secret(),
		resume: false,
	});
	try {
		for (const role of ["player", "spectator"] as const) {
			expect(() => r.attach(req(role))).toThrow("FORBIDDEN");
			const a = r.invite(role),
				b = r.invite(role);
			const original = { ...req(role), invite: a };
			const id = r.attach(original).id;
			expect(() => r.attach({ ...req(role), invite: a })).toThrow("FORBIDDEN");
			expect(() =>
				r.attach({
					...req(role === "player" ? "spectator" : "player"),
					invite: b,
				}),
			).toThrow("FORBIDDEN");
			expect(r.attach({ ...req(role), invite: b }).id).not.toBe(id);
			const resume = { ...req(role), proof: original.proof, resume: true };
			expect(r.attach(resume).id).toBe(id);
			expect(() =>
				r.attach({ ...req(role), invite: r.invite(role, -1000) }),
			).toThrow("FORBIDDEN");
		}
	} finally {
		r.close();
	}
});
