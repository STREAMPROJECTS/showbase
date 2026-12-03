import type { GameModule } from "../../packages/sdk/index.js";
import { origin, relayOrigin } from "../config.js";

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
