import { describe, it, expect } from "vitest";
import { canAdmitSocket, guestSeats, spareSeats } from "../deploy/cloudflare/capacity.js";
describe("room admission on the server", () => {
	it("takes a whole stream in and still lets the Host come back", () => {
		expect(guestSeats).toBeGreaterThanOrEqual(1000);
		expect(canAdmitSocket(false, guestSeats, 1)).toBe(true);
		// A page that changes its line has two for a moment, also in a full room.
		expect(canAdmitSocket(false, guestSeats + 3, 3)).toBe(true);
		expect(canAdmitSocket(false, guestSeats + spareSeats, 0)).toBe(false);
		expect(canAdmitSocket(false, guestSeats + spareSeats + 3, 3)).toBe(false);
		expect(canAdmitSocket(true, guestSeats, 0)).toBe(true);
		expect(canAdmitSocket(true, guestSeats + 2, 2)).toBe(true);
		expect(canAdmitSocket(true, 12, 8)).toBe(false);
	});
});
