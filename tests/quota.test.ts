import { describe, it, expect } from "vitest";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { publicQuota, quotaGroups, refuse } from "../apps/platform/quota.js";
const limits = new Map([...readFileSync("apps/platform/quota.sql", "utf8").matchAll(/when '([a-z]+)' then ([0-9]+)/g)].map((m) => [m[1], Number(m[2])]));
describe("production quota admission", () => {
	it("knows a limit for every group", () => {
		for (const group of quotaGroups.values()) expect(limits.get(group), group).toBeGreaterThan(0);
	});
	// The relay takes 600 connections a minute from one address: the site lets as many sign in.
	it("lets a hall or a mobile operator behind one address come into a game within a minute", async () => {
		const counts = new Map<string, number>();
		const send: typeof fetch = async (_url, opts) => {
			const { p_group, p_slot } = JSON.parse(String(opts?.body));
			const key = `${p_group}/${p_slot}`;
			counts.set(key, (counts.get(key) ?? 0) + 1);
			return Response.json((counts.get(key) ?? 0) <= (limits.get(p_group) ?? 0));
		};
		const ask = (method: string, url: string) =>
			publicQuota({ method, url, headers: { "x-vercel-forwarded-for": "192.0.2.10", cookie: "test-only" } } as unknown as IncomingMessage, "https://provider.invalid", "public", secret, send);
		for (let seat = 0; seat < 600; seat++)
			for (const [method, url] of [["POST", "/api/resolve"], ["GET", "/api/twitch/start"], ["GET", "/api/twitch/callback"], ["GET", "/api/session"], ["POST", "/api/play-ticket"]] as const)
				expect(await ask(method, url)).toBe(200);
		// What guesses or changes something stays at the pace of one household.
		for (let n = 0; n < 20; n++) expect(await ask("POST", "/api/twitch/approve")).toBe(200);
		expect(await ask("POST", "/api/twitch/approve")).toBe(429);
	});
	it("shows a page that goes on by itself to somebody on the way to Twitch and back", () => {
		for (const [url, page] of [["/api/twitch/start?returnTo=%2Fwheel%2F", true], ["/api/twitch/callback?code=x&state=y", true], ["/api/session", false]] as const) {
			let head: Record<string, string> = {}, body = "";
			refuse({ method: "GET", url } as IncomingMessage, { writeHead: (_: number, h: Record<string, string>) => { head = h; }, end: (text: string) => { body = text; } } as unknown as ServerResponse, 429);
			expect(head["Content-Type"]?.startsWith("text/html")).toBe(page);
			expect(body.includes('http-equiv="refresh"')).toBe(page);
			expect(body).not.toContain("code=x");
			expect(Number(head["Retry-After"])).toBeGreaterThan(3);
		}
	});
	it("does not spin the sign-in page while the service is down", () => {
		let head: Record<string, string> = {}, body = "";
		refuse({ method: "GET", url: "/api/twitch/start" } as IncomingMessage, { writeHead: (_: number, h: Record<string, string>) => { head = h; }, end: (text: string) => { body = text; } } as unknown as ServerResponse, 503);
		expect(head["Content-Type"]).toMatch(/^text\/html/);
		expect(body).not.toContain("http-equiv");
		expect(body).toContain("Попробовать ещё раз");
		expect(body).toContain('href="/"');
	});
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
