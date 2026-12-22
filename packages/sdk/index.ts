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
		/** The game may correct `name` when the profile of the player comes late: the program's list of guests shows it. */
		actor: Actor<unknown>,
		out: (body: Record<string, unknown>) => void,
		relay: boolean,
	): void;
	receive(peer: string, payload: unknown): void;
	/** The organizer removed this person from the room: their place in the game goes too. Comes before `disconnect`. */
	remove?(actor: string): void;
	disconnect(peer: string): void;
	close(): void;
	/** For the check before a show: whether a round can start right now, and what is missing in the organizer's words. */
	ready?(): { ok: boolean; text: string };
	/** Local screen only: the largest upload a one-time token the app gave its owner page allows, without using it. */
	uploadAllowed?(token: string): number | undefined;
	/** Local screen only: the request body is in `file`; the app uses the token and takes the file over. */
	upload?(token: string, file: string, bytes: number): Promise<{ status: number; body: Record<string, unknown> }>;
	/** Local screen only: a stored media file by its sha256, for the owner and OBS pages on this computer. */
	media?(id: string): { file: string; mime: string; bytes: number } | undefined;
}
/** What a page has to know about its connection for cameras. */
export interface CameraNews {
	offer?: string;
	n?: number;
	stun?: string;
	turn?: { urls: string; username: string; credential: string; only: boolean };
	open?: boolean;
	/** 2: all pictures; 1: the line is weak, only the one in focus and the organizer; 0: voices only. */
	level?: number;
	off?: "unavailable" | "full" | "failed";
}
/**
 * Cameras and microphones of the people in the game, passed on by this computer: a page is connected to it alone and
 * never to another page. Nothing is recorded. The game decides who may watch and who sends for which place.
 */
export interface RoomCameras {
	readonly available: boolean;
	open(page: string, tell: (news: CameraNews) => void, local: boolean): void;
	answer(page: string, n: unknown, sdp: unknown): void;
	/** Nothing of a page goes on without a place and a switched-on camera or microphone. */
	place(page: string, slot: number | null, sends: { video: boolean; audio: boolean }): void;
	/** Hides a place from everybody. */
	cover(slot: number, hidden: { video: boolean; audio: boolean }): void;
	/** Whose picture a weak line keeps. */
	focus(slot: number | null): void;
	close(page: string): void;
}
export interface RoomAppOptions {
	/** Only for a game that asks for it (`cameras` in its entry). */
	cameras?: RoomCameras;
	file: string;
	link(kind: "player" | "admin" | "overlay"): string;
	/** A finished round. It is on the disk when this returns; it throws when the disk has not taken it (see Reports). */
	round(event: Record<string, unknown>): void;
	/** The organizer's display name and https picture from the signed-in account, when there is one. */
	host?: { name: string; avatar?: string };
	/** A directory of this room only, for the app's own files. */
	data?: string;
	/** A directory the app keeps across the organizer's rooms, e.g. imported question packs. */
	library?: string;
	/** A rehearsal: this many test players sit down and play by themselves. */
	practice?: number;
}
