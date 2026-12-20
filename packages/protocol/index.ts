import { z } from "zod";

export const version = 1;
export const v = z.literal(version);
export const roles = z.enum([
	"owner",
	"admin",
	"player",
	"spectator",
	"overlay",
]);
export type Role = z.infer<typeof roles>;
export const roomCode = z.string().regex(/^[A-F0-9]{8}$/);
export const proof = z.string().regex(/^[a-f0-9]{64}$/);
export const peerId = z.uuid();
export const join = z.strictObject({
	v,
	type: z.literal("join"),
	room: roomCode,
	role: roles,
	name: z.string().trim().min(1).max(40),
	proof,
	invite: proof.optional(),
	localProfile: proof.optional(),
	resume: z.boolean(),
	delta: z.literal(true).optional(),
	rtc: z.literal(true).optional(),
	fallback: z.literal(true).optional(),
	/** Pages of 0.8 behind a provider that freezes lines asked for nothing but the way to a direct channel. */
	quiet: z.literal(true).optional(),
	/** Newer ones change the line in time (thin-line.ts). The server keeps this word to itself. */
	line: z.strictObject({ id: z.uuid(), bytes: z.number().int().min(1000).max(12000) }).optional(),
});
/** The first frame of a Host on its next line: how many messages of the server it has read on the old one. */
export const take = z.strictObject({ v, type: z.literal("take"), got: z.number().int().min(0) });
/** The first frame of a page's next line. */
export const nextLine = z.strictObject({ v, type: z.literal("line"), id: z.uuid(), bytes: z.number().int().min(1000).max(12000) });
export type Join = z.infer<typeof join>;
export const command = z.strictObject({
	v,
	type: z.literal("command"),
	room: roomCode,
	id: z.uuid(),
	kind: z.string().min(1).max(64),
	payload: z.unknown(),
	expectedRevision: z.number().int().nonnegative(),
});
export type Command = z.infer<typeof command>;
export const listing = z.strictObject({
	gameId: z.string().regex(/^[a-z0-9.-]{1,80}$/),
});
export const visibility = z.strictObject({
	v,
	type: z.literal("visibility"),
	listing: listing.nullable(),
});
export const hello = z.strictObject({
	v,
	type: z.literal("register"),
	room: roomCode,
	device: proof,
	listing: listing.optional(),
	transport: z.enum(["protected", "direct-only", "prefer-direct"]).optional(),
	/** A line with the same id takes the place of the previous one and no guest notices (backlog.ts). */
	line: z.strictObject({ id: z.uuid(), bytes: z.number().int().min(1000).max(12000).optional() }).optional(),
});
export const grant = z.strictObject({
	v,
	type: z.literal("grant"),
	token: proof,
});
export const ping = z.strictObject({ v, type: z.literal("ping"), id: peerId });
export const signal = z
	.strictObject({
		v,
		type: z.literal("signal"),
		answer: z.string().min(1).max(12000).optional(),
		failed: z.literal(true).optional(),
	})
	.refine((m) => Boolean(m.answer) !== Boolean(m.failed));
export const page = z.strictObject({
	v,
	type: z.literal("page"),
	room: roomCode,
	id: z.uuid(),
	name: z.string().max(32),
	cursor: z.number().int().nonnegative().max(2147483647),
});
export type PageRequest = z.infer<typeof page>;
export const browserAction = z.discriminatedUnion("type", [
	ping,
	command,
	page,
]);
/** A big frame does not go through a short line whole (backlog.ts). */
const piece = { v, type: z.literal("piece"), i: z.number().int().min(0).max(255), text: z.string().max(1000), last: z.boolean() };
const guestPiece = z.strictObject({ ...piece, peer: peerId });
export const pagePiece = z.strictObject(piece);
const toHost = [
	z.strictObject({ v, type: z.literal("signal"), peer: peerId, signal }),
	z.strictObject({ v, type: z.literal("attach"), peer: peerId, join }),
	z.strictObject({
		v,
		type: z.literal("dispatch"),
		peer: peerId,
		command: z.union([command, page]),
	}),
	z.strictObject({ v, type: z.literal("ping"), peer: peerId, id: peerId }),
	z.strictObject({ v, type: z.literal("detach"), peer: peerId }),
] as const;
export const guestFrame = z.discriminatedUnion("type", toHost);
export type GuestFrame = z.infer<typeof guestFrame>;
export const inbound = z.discriminatedUnion("type", [
	z.strictObject({
		v,
		type: z.literal("registered"),
		room: roomCode,
		// The largest message with several deliveries inside, in bytes. Only Hosts that can use it are told.
		batch: z.number().int().min(16384).max(1048576).optional(),
		// The next line of a room that goes on: how many messages of the Host the server has read on the old one.
		got: z.number().int().min(0).optional(),
	}),
	// The server has changed over: the old line is not needed any more.
	z.strictObject({ v, type: z.literal("taken") }),
	...toHost,
	// Only for a Host with short lines: the rest waits for the next one, and the next one begins with several at once.
	z.strictObject({ v, type: z.literal("more") }),
	guestPiece,
	z.strictObject({ v, type: z.literal("batch"), items: z.array(z.discriminatedUnion("type", [...toHost, guestPiece])).min(1).max(64) }),
]);
export type Inbound = z.infer<typeof inbound>;
const toGuest = [
	z.strictObject({
		v,
		type: z.literal("deliver"),
		peer: peerId,
		body: z.record(z.string(), z.unknown()),
	}),
	z.strictObject({
		v,
		type: z.literal("drop"),
		peer: peerId,
		code: z.enum([
			"REPLACED",
			"UNAUTHENTICATED",
			"ROOM_FULL",
			"ROOM_LIMIT",
			"ROUND_STARTED",
			"RTC_FALLBACK",
			"RTC_RECONNECT",
			"RATE_LIMITED",
			"DIRECT_UNAVAILABLE",
			"FORBIDDEN",
			"INTERNAL",
		]),
	}),
] as const;
export const delivery = z.discriminatedUnion("type", toGuest);
/** What a Host writes into its line: whole frames, or the parts of big ones. */
export const outbound = z.discriminatedUnion("type", [...toGuest, guestPiece]);
export const batch = z.strictObject({
	v,
	type: z.literal("batch"),
	items: z.array(outbound).min(1).max(1024),
});
export class Fault extends Error {}
export function reject(code: string): never {
	throw new Fault(code);
}
export function errorCode(e: unknown) {
	return e instanceof Fault ? e.message : "INTERNAL";
}
export function parse<T>(schema: z.ZodType<T>, value: unknown): T {
	if (value && typeof value === "object" && "v" in value && value.v !== version)
		reject("VERSION_MISMATCH");
	const result = schema.safeParse(value);
	if (!result.success) reject("INVALID_PAYLOAD");
	return result.data;
}
