import { expect, test } from "vitest";
import { assets, lotomalSession, quizSession, sessionShims, wheelSession } from "../apps/web/assets.js";
import { policy } from "../apps/web/serve.js";
import { quizFiles, quizPages, quizSession as moduleSession } from "../games/quiz/files.js";
import { wheelFiles, wheelPages, wheelSession as wheelModuleSession } from "../games/wheel/files.js";

test("the quiz pages the site serves are exactly the module's public files", () => {
	expect(quizSession).toBe(moduleSession);
	expect(sessionShims).toEqual(new Set([lotomalSession, quizSession, wheelSession]));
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
