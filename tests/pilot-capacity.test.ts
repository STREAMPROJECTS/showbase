import { describe, it, expect } from "vitest";
import { canAdmitSocket } from "../deploy/cloudflare/capacity.js";
describe("pilot room admission", () => {
	it("reserves capacity for the authoritative Host across reconnects", () => {
		expect(canAdmitSocket(false, 45, 0)).toBe(false);
		expect(canAdmitSocket(true, 45, 0)).toBe(true);
		expect(canAdmitSocket(true, 47, 2)).toBe(true);
		expect(canAdmitSocket(true, 12, 3)).toBe(false);
		expect(canAdmitSocket(false, 47, 3)).toBe(true);
		expect(canAdmitSocket(false, 48, 3)).toBe(false);
	});
});
