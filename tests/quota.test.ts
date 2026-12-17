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

describe("quota registry", () => {
	it("names a shared quota group, or the reason for none, for every API route", async () => {
		const { readFileSync } = await import("node:fs");
		const { quotaGroups, unmetered } = await import("../apps/platform/quota.js");
		const source = ["apps/platform/http.ts", "apps/platform/twitch-routes.ts"].map((f) => readFileSync(f, "utf8")).join("\n");
		const routes = new Set([...source.matchAll(/"(\/api\/[a-z][a-z/-]*[a-z])"/g)].map((m) => m[1] as string));
		const known = new Set([...quotaGroups.keys(), ...unmetered.keys()].map((k) => k.split(" ")[1]));
		const missing = [...routes].filter((r) => !known.has(r));
		expect(missing).toEqual([]);
		for (const key of quotaGroups.keys()) expect(unmetered.has(key), key).toBe(false);
		// The two routes 0.5.7 left out (review of 2026-12-16).
		expect(quotaGroups.get("POST /api/avatar")).toBe("account");
		expect(quotaGroups.get("POST /api/profile-view")).toBe("read");
		// The public profile is read without signing in: the shared «read» budget limits it on Vercel.
		expect(quotaGroups.get("POST /api/profile-public")).toBe("read");
	});
});
