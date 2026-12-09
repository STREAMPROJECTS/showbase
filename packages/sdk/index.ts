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
	// Only for byte-compatible save formats that the prior module can still read.
	readableSaveVersions?: readonly string[];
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
	// Optional, first-party lifecycle events committed atomically with the command.
	roundEvent?(
		before: Readonly<S>,
		after: Readonly<S>,
		actor: Readonly<Actor<P>>,
	):
		| { type: "started"; round: number }
		| { type: "finished"; round: number; winner: string; draws: number }
		| undefined;
	rosterRoles?: readonly Role[];
	pages?: Readonly<Record<string, readonly Role[]>>;
	view(
		state: Readonly<S>,
		actor: Readonly<Actor<P>>,
		page?: { name: string; cursor: number },
		roster?: readonly { id: string; name: string; online?: boolean }[],
	): Record<string, unknown>;
}

/**
 * A trusted first-party game that keeps its own authoritative store and pages, e.g. the original Lotomal.
 * The runtime still admits every seat (role, invitation, proof, kick); only "app" commands reach it.
 * Third-party code never gets this interface: it runs inside the Host process.
 */
export interface RoomApp {
	connect(
		peer: string,
		actor: Readonly<Actor<unknown>>,
		out: (body: Record<string, unknown>) => void,
		relay: boolean,
	): void;
	receive(peer: string, payload: unknown): void;
	disconnect(peer: string): void;
	close(): void;
}
export interface RoomAppOptions {
	file: string;
	link(kind: "player" | "admin" | "overlay"): string;
	round(event: Record<string, unknown>): void;
	/** The organizer's display name and https picture from the signed-in account, when there is one. */
	host?: { name: string; avatar?: string };
}
