import { z } from "zod";
import type { Listing } from "./catalog.js";
export const displayName = z
	.string()
	.trim()
	.min(1)
	.max(40)
	.regex(/^[^\p{Cc}]+$/u);
export const editProfile = z.strictObject({ name: displayName });
export const acquisition = z.strictObject({
	gameId: z.string().regex(/^[a-z0-9.-]{1,80}$/),
});
export interface User {
	id: string;
	email?: string;
	name: string;
	twitchLinked?: boolean;
	twitch?: { id: string; login: string | null; name: string; avatar: string };
	discoveryEnabled?: boolean;
}
export interface Session {
	user: User | null;
	library: string[];
	message?: string;
}
export interface Tokens {
	access: string;
	refresh?: string;
}
export interface Context {
	tokens: Tokens;
	setTokens: (tokens: Tokens) => void;
}
export interface Lobby {
	code: string;
	title: string;
	gameId: string;
	port?: number;
}
export const loggedOut = (): Session => ({ user: null, library: [] });
export class PlatformError extends Error {
	constructor(
		public readonly status: number,
		message: string,
	) {
		super(message);
	}
}
export interface PlatformStore {
	games(): Promise<Listing[]>;
	lobbies(): Promise<Lobby[]>;
	session(ctx: Context): Promise<Session>;
	logout(ctx: Context): Promise<Session>;
	rename(name: string, ctx: Context): Promise<Session>;
	acquire(gameId: string, ctx: Context): Promise<Session>;
	close(): void;
}
