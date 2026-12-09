import { expect, test } from "vitest";
import { assets, lotomalSession, quizSession, sessionShims } from "../apps/web/assets.js";
import { policy } from "../apps/web/serve.js";
import { quizFiles, quizPages, quizSession as moduleSession } from "../games/quiz/files.js";

test("the quiz pages the site serves are exactly the module's public files", () => {
	expect(quizSession).toBe(moduleSession);
	expect(sessionShims).toEqual(new Set([lotomalSession, quizSession]));
	const served = [...assets].filter(([url]) => url.startsWith("/quiz/")).map(([url, [source, mime]]) => [url, source, mime]);
	expect(served.sort()).toEqual(quizFiles.map((row) => [...row]).sort());
	// Every role page of the module is one of those files.
	for (const page of Object.values(quizPages)) expect(assets.has(page)).toBe(true);
});

test("quiz pages may show pack media from blob: URLs and uploaded avatars from the site only", () => {
	const page = policy("/quiz/host.html", "wss://relay.example", "https://showbase.example");
	expect(page).toContain("img-src 'self' data: https://static-cdn.jtvnw.net https://showbase.example blob:");
	expect(page).toContain("media-src 'self' blob:");
	expect(page).toContain("script-src 'self';");
	expect(page).not.toContain("unsafe-inline");
	// Other pages keep their own policies.
	expect(policy("/", "wss://relay.example", "https://showbase.example")).not.toContain("blob:");
	expect(policy("/lotomal/", "wss://relay.example")).toContain("img-src 'self' data: https://static-cdn.jtvnw.net;");
});
