import type { z } from "zod";
import type { Role } from "../protocol/index.js";

export interface Actor<P> {
	id: string;
	role: Role;
	name: string;
	privateData: P;
}
export interface GameModule<S, P> {
	manifest: {
		manifestVersion: 1;
		sdkVersion: 1;
		id: string;
		version: string;
		stateVersion: number;
	};
	state: z.ZodType<S>;
	privateData: z.ZodType<P>;
	initial(): S;
	admit?(
		state: Readonly<S>,
		role: Role,
		seats: Readonly<Partial<Record<Role, number>>>,
	): void;
	createPrivate(role: Role, randomSecret: () => string): P;
	actions: Readonly<
		Record<string, { roles: readonly Role[]; payload: z.ZodType<unknown> }>
	>;
	reduce(
		state: Readonly<S>,
		kind: string,
		payload: unknown,
		actor: Readonly<Actor<P>>,
	): S;
	view(state: Readonly<S>, actor: Readonly<Actor<P>>): Record<string, unknown>;
}
