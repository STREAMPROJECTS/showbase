import { z } from "zod";
import type { GameModule } from "../../packages/sdk/index.js";
import { reject } from "../../packages/protocol/index.js";

const state = z.strictObject({
	phase: z.enum(["lobby", "playing"]),
	score: z.number().int().nonnegative(),
});
const privateData = z
	.string()
	.regex(/^[a-f0-9]{32}$/)
	.nullable();
const empty = z.strictObject({});
export const counter: GameModule<
	z.infer<typeof state>,
	z.infer<typeof privateData>
> = {
	manifest: {
		manifestVersion: 1,
		sdkVersion: 1,
		id: "showbase.test-game",
		version: "0.1.0",
		stateVersion: 1,
	},
	state,
	privateData,
	initial: () => ({ phase: "lobby", score: 0 }),
	createPrivate: (role, randomSecret) =>
		role === "player" ? randomSecret() : null,
	actions: {
		start: { roles: ["owner", "admin"], payload: empty },
		increment: { roles: ["player"], payload: empty },
		finish: { roles: ["owner"], payload: empty },
	},
	reduce(state, kind) {
		if (kind === "start" && state.phase === "lobby")
			return { phase: "playing", score: 0 };
		if (kind === "finish" && state.phase === "playing")
			return { ...state, phase: "lobby" };
		if (kind === "increment" && state.phase === "playing")
			return { ...state, score: state.score + 1 };
		return reject("INVALID_PHASE");
	},
	view(state, actor) {
		return {
			...state,
			...(actor.role === "player" ? { personal: actor.privateData } : {}),
		};
	},
};
