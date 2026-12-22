import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { assets, lotomalSession, pokerSession, quizSession, sessionShims, wheelSession } from "../apps/web/assets.js";
import { policy } from "../apps/web/serve.js";
import { quizFiles, quizPages, quizSession as moduleSession } from "../games/quiz/files.js";
import { pokerFiles, pokerPages, pokerSession as pokerModuleSession } from "../games/poker/files.js";
import { wheelFiles, wheelPages, wheelSession as wheelModuleSession } from "../games/wheel/files.js";

test("the quiz pages the site serves are exactly the module's public files", () => {
	expect(quizSession).toBe(moduleSession);
	expect(sessionShims).toEqual(new Set([lotomalSession, quizSession, wheelSession, pokerSession]));
	const served = [...assets].filter(([url]) => url.startsWith("/quiz/")).map(([url, [source, mime]]) => [url, source, mime]);
	expect(served.sort()).toEqual(quizFiles.map((row) => [...row]).sort());
	// Every role page of the module is one of those files.
	for (const page of Object.values(quizPages)) expect(assets.has(page)).toBe(true);
});

test("quiz pages may show pack media from blob: URLs and uploaded avatars from the site only", () => {
	const page = policy("/quiz/host.html", "wss://relay.example", "https://showbase.example");
	expect(page).toContain("img-src 'self' data: https://static-cdn.jtvnw.net https://showbase.example blob:");
	expect(page).toContain("media-src 'self' blob:");
	// The table reads a sound with fetch: without this no player away from the organizer's computer hears the pack.
	expect(page).toContain("connect-src 'self' wss://relay.example https://relay.example blob:;");
	expect(page).toContain("script-src 'self';");
	expect(page).not.toContain("unsafe-inline");
	// Other pages keep their own policies.
	expect(policy("/", "wss://relay.example", "https://showbase.example")).not.toContain("blob:");
	expect(policy("/lotomal/", "wss://relay.example")).toContain("img-src 'self' data: https://static-cdn.jtvnw.net;");
});

test("the wheel pages the site serves are exactly the module's public files", () => {
	expect(wheelSession).toBe(wheelModuleSession);
	const served = [...assets].filter(([url]) => url.startsWith("/wheel/")).map(([url, [source, mime]]) => [url, source, mime]);
	expect(served.sort()).toEqual(wheelFiles.map((row) => [...row]).sort());
	for (const page of Object.values(wheelPages)) expect(assets.has(page)).toBe(true);
	// Nothing of the rules or of the ready words is public.
	for (const [, source] of wheelFiles) expect(source).toMatch(/\/public\//);
	const scene = "http://127.0.0.1:4380";
	expect(policy("/wheel/overlay.html", "wss://relay.example", "", scene)).toContain(`frame-ancestors ${scene}`);
	expect(policy("/wheel/host.html", "wss://relay.example", "", scene)).toContain("frame-ancestors 'none'");
	expect(policy("/wheel/", "wss://relay.example")).not.toContain("unsafe-inline");
});

test("the poker pages the site serves are exactly the module's public files, and only they may ask for a camera", async () => {
	expect(pokerSession).toBe(pokerModuleSession);
	const served = [...assets].filter(([url]) => url.startsWith("/poker/")).map(([url, [source, mime]]) => [url, source, mime]);
	expect(served.sort()).toEqual(pokerFiles.map((row) => [...row]).sort());
	for (const page of Object.values(pokerPages)) expect(assets.has(page)).toBe(true);
	// The rules, the deck and the test players stay on the organizer's computer.
	for (const [, source] of pokerFiles) expect(source).toMatch(/\/public\//);
	const scene = "http://127.0.0.1:4380";
	expect(policy("/poker/overlay.html", "wss://relay.example", "", scene)).toContain(`frame-ancestors ${scene}`);
	expect(policy("/poker/", "wss://relay.example", "", scene)).toContain("frame-ancestors 'none'");
	expect(policy("/poker/", "wss://relay.example")).not.toContain("unsafe-inline");
	// The public site: Vercel sends these headers with the pages.
	const { headers } = JSON.parse(await readFile("vercel.json", "utf8")) as { headers: { source: string; headers: { key: string; value: string }[] }[] };
	const camera = (path: string) => headers.filter((rule) => new RegExp(`^${rule.source}$`).test(path)).flatMap((rule) => rule.headers).filter((row) => row.key === "Permissions-Policy").map((row) => row.value);
	for (const path of ["/", "/quiz/", "/wheel/index.html", "/lotomal/", "/api/catalog"]) expect(camera(path), path).toEqual(["camera=(), microphone=(), geolocation=()"]);
	for (const path of ["/poker/", "/poker/index.html", "/poker"]) expect(camera(path), path).toEqual(["camera=(self), microphone=(self), geolocation=()"]);
});
