import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { isLotomalFieldBuild } from "../desktop/deployment.js";
import type { GameModule, RoomApp, RoomAppOptions } from "../../packages/sdk/index.js";
import { reject } from "../../packages/protocol/index.js";
import { origin, relayOrigin } from "../config.js";

// Field capability belongs to the installed bundle, independently of process flags.
function fieldPilotEnabled() {
	if (process.env.SHOWBASE_LOTOMAL_FIELD !== "1") return false;
	const policy = JSON.parse(
		readFileSync(new URL("../../../deployment.json", import.meta.url), "utf8"),
	);
	if (
		!isLotomalFieldBuild(policy) ||
		policy.site !== origin ||
		policy.relay !== relayOrigin ||
		process.env.SHOWBASE_GAME_ID !== "lotomal" ||
		process.env.SHOWBASE_TRANSPORT !== "protected" ||
		process.env.SHOWBASE_ACCEPT_IP_EXPOSURE ||
		process.env.SHOWBASE_ALLOW_GUEST_CODES !== "no" ||
		process.env.SHOWBASE_PUBLIC_LISTING !== "no" ||
		process.env.SHOWBASE_EXPERIMENTAL_LOTOMAL === "1" ||
		process.env.SHOWBASE_LOCAL_STATS_SCOPE
	)
		throw Error("Closed field room policy mismatch");
	return true;
}

export const fieldPilot = fieldPilotEnabled();

// This allowlist is shipped with the Host. Module IDs never become import paths.
const loaders = new Map([
	[
		"showbase.test-game",
		async () => (await import("../../games/test-game/index.js")).counter,
	],
]);

export type LoadedGame = {
	module: GameModule<unknown, unknown>;
	openApp?: (options: RoomAppOptions) => RoomApp;
	// A room app's own pages by role, and the file name of its room database.
	pages?: Readonly<Record<string, string>>;
	store?: string;
	/** Players see each other: the room passes on their cameras. */
	cameras?: boolean;
};

// The original Lotomal keeps its own store; the runtime only admits seats for it.
function shell(manifest: GameModule<unknown, unknown>["manifest"]): GameModule<unknown, unknown> {
	return {
		manifest,
		state: z.strictObject({}),
		privateData: z.null(),
		initial: () => ({}),
		createPrivate: () => null,
		actions: {},
		reduce: () => reject("FORBIDDEN"),
		view: () => ({ app: manifest.id }),
	};
}
// Installed Host: the module directory. Source checkout: the first-party folder.
function lotomalEntry() {
	const installed = new URL("../../games/lotomal/showbase.mjs", import.meta.url);
	return existsSync(installed)
		? installed.href
		: new URL("../../../games/lotomal-original/showbase.mjs", import.meta.url).href;
}

export async function loadGame(id = "showbase.test-game"): Promise<LoadedGame> {
	if (id === "lotomal") {
		const app = (await import(lotomalEntry())) as {
			manifest: GameModule<unknown, unknown>["manifest"];
			openLotomal: (options: RoomAppOptions) => RoomApp;
		};
		return {
			module: shell(app.manifest),
			openApp: app.openLotomal,
			// No spectator page: Lotomal's audience watches the organizer's stream (ADR 0027); everyone in the room
			// plays with a card.
			pages: { player: "/lotomal/", owner: "/lotomal/", admin: "/lotomal/admin.html", overlay: "/lotomal/overlay.html" },
			store: "lotomal.sqlite",
		};
	}
	// «Своя игра»: the installed module directory and the compiled source share one path under dist/.
	if (id === "quiz-board") {
		const app = (await import(new URL("../../games/quiz/showbase.js", import.meta.url).href)) as {
			manifest: GameModule<unknown, unknown>["manifest"];
			openQuiz: (options: RoomAppOptions & { data: string }) => RoomApp;
		};
		const { quizPages } = (await import(new URL("../../games/quiz/files.js", import.meta.url).href)) as {
			quizPages: Readonly<Record<string, string>>;
		};
		return {
			module: shell(app.manifest),
			openApp: (options) => app.openQuiz({ ...options, data: options.data ?? "" }),
			pages: quizPages,
			store: "quiz.sqlite",
		};
	}
	if (id === "wheel-show") {
		const app = (await import(new URL("../../games/wheel/showbase.js", import.meta.url).href)) as {
			manifest: GameModule<unknown, unknown>["manifest"];
			openWheel: (options: RoomAppOptions) => RoomApp;
		};
		const { wheelPages } = (await import(new URL("../../games/wheel/files.js", import.meta.url).href)) as {
			wheelPages: Readonly<Record<string, string>>;
		};
		return { module: shell(app.manifest), openApp: app.openWheel, pages: wheelPages, store: "wheel.sqlite" };
	}
	if (id === "poker-table") {
		const app = (await import(new URL("../../games/poker/showbase.js", import.meta.url).href)) as {
			manifest: GameModule<unknown, unknown>["manifest"];
			openPoker: (options: RoomAppOptions) => RoomApp;
		};
		const { pokerPages } = (await import(new URL("../../games/poker/files.js", import.meta.url).href)) as {
			pokerPages: Readonly<Record<string, string>>;
		};
		return { module: shell(app.manifest), openApp: app.openPoker, pages: pokerPages, store: "poker.sqlite", cameras: true };
	}
	const load = loaders.get(id);
	if (!load) throw Error("Unsupported first-party module");
	return { module: await load() };
}
