// This allowlist is shipped with the Host. Module IDs never become import paths.
const loaders = new Map([
	[
		"showbase.test-game",
		async () => (await import("../../games/test-game/index.js")).counter,
	],
]);

export async function loadGame(id = "showbase.test-game") {
	const load = loaders.get(id);
	if (!load) throw Error("Unsupported first-party module");
	return load();
}
