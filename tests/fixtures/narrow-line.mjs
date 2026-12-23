// Preloaded into the process of the cameras by a test: whatever leaves the organizer's computer goes through a line with a
// width, a queue, a delay and losses. The program itself knows nothing of it.
import { registerHooks } from "node:module";

const made = new URL("./narrow-line-library.mjs", import.meta.url).href;
registerHooks({
	resolve: (name, context, next) => (name === "node-datachannel" && context.parentURL !== made ? { url: made, shortCircuit: true } : next(name, context)),
});
