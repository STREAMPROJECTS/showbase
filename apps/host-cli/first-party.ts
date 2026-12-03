import { readFileSync } from "node:fs";
import { isLotomalFieldBuild } from "../desktop/deployment.js";
import type { GameModule } from "../../packages/sdk/index.js";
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

export async function loadGame(
	id = "showbase.test-game",
): Promise<GameModule<unknown, unknown>> {
	if (fieldPilot && id === "lotomal")
		return (await import("../../games/lotomal/index.js")).lotomal;
	if (
		id === "lotomal" &&
		process.env.SHOWBASE_EXPERIMENTAL_LOTOMAL === "1" &&
		new URL(origin).hostname === "127.0.0.1" &&
		new URL(relayOrigin).hostname === "127.0.0.1"
	) {
		return (await import("../../games/lotomal/index.js")).lotomal;
	}
	const load = loaders.get(id);
	if (!load) throw Error("Unsupported first-party module");
	return load();
}
