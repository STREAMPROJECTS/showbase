import { describe, it, expect } from "vitest";
import type { IncomingMessage } from "node:http";
import { publicQuota } from "../apps/platform/quota.js";
describe("production quota admission", () => {
	const req = {
		method: "POST",
		url: "/api/device",
		headers: {
			"x-vercel-forwarded-for": "192.0.2.6",
			"x-forwarded-for": "ignored",
		},
	} as unknown as IncomingMessage;
	const secret = "a".repeat(32);
	it("uses a bounded keyed bucket and never forwards the source address", async () => {
		const send: typeof fetch = async (url, opts) => {
			expect(String(url)).toBe(
				"https://provider.invalid/rest/v1/rpc/sb_consume_quota",
			);
			const payload = String(opts?.body);
			expect(payload).not.toContain("192.0.2.6");
			const { p_group, p_slot } = JSON.parse(payload);
			expect(p_group).toBe("device");
			expect(p_slot).toBeGreaterThanOrEqual(0);
			expect(p_slot).toBeLessThan(4096);
			return Response.json(false);
		};
		expect(
			await publicQuota(
				req,
				"https://provider.invalid",
				"public",
				secret,
				send,
			),
		).toBe(429);
	});
	it.each([
		["GET", "/api/lobbies"],
		["GET", "/api/session"],
		["GET", "/api/devices"],
		["POST", "/api/profile"],
		["POST", "/api/library"],
		["POST", "/api/devices"],
		["GET", "/api/social"],
		["POST", "/api/friends"],
		["POST", "/api/squads"],
	])("checks shared quotas for %s %s", async (method, url) => {
		const authenticated = {
			method,
			url,
			headers: { cookie: "test-only" },
		} as IncomingMessage;
		expect(
			await publicQuota(
				authenticated,
				"https://provider.invalid",
				"public",
				undefined,
			),
		).toBe(503);
	});
	it("keeps an anonymous session lookup local", async () => {
		const anonymous = {
			method: "GET",
			url: "/api/session",
			headers: {},
		} as IncomingMessage;
		expect(
			await publicQuota(
				anonymous,
				"https://provider.invalid",
				"public",
				undefined,
			),
		).toBe(200);
	});
	it("fails closed when the limiter is not configured or responds incorrectly", async () => {
		expect(
			await publicQuota(req, "https://provider.invalid", "public", undefined),
		).toBe(503);
		expect(
			await publicQuota(
				req,
				"https://provider.invalid",
				"public",
				secret,
				async () => Response.json({}),
			),
		).toBe(503);
	});
});
