import { expect, it } from "vitest";
import { deviceId, Devices } from "../apps/relay/devices.js";
import { secret } from "../packages/host-runtime/index.js";
it("moves only a revoked room reservation to a fresh enrolled device", () => {
	const db = new Devices(":memory:"),
		old = secret(),
		next = secret(),
		code = "AABBCCDD";
	try {
		const a = db.enroll(deviceId(old)),
			b = db.enroll(deviceId(next));
		db.authorize(old, code);
		expect(() => db.rotate(a, b)).toThrow("ROOM_RESERVED");
		db.revoke(a);
		expect(() => db.authorize(next, code)).toThrow("ROOM_RESERVED");
		db.rotate(a, b);
		expect(db.authorize(next, code)).toBe(b);
		expect(() => db.authorize(old, code)).toThrow("UNAUTHENTICATED");
	} finally {
		db.close();
	}
});
