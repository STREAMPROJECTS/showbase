import { z } from "zod";
import type { Listing } from "./catalog.js";
export const displayName = z
	.string()
	.trim()
	.min(1)
	.max(40)
	.regex(/^[^\p{Cc}]+$/u);
const email = z.email().trim().max(254).toLowerCase();
export const credentials = z.strictObject({
	email,
	password: z.string().min(10).max(128),
});
export const registration = credentials.extend({ name: displayName });
export const editProfile = z.strictObject({ name: displayName });
export const acquisition = z.strictObject({
	gameId: z.string().regex(/^[a-z0-9.-]{1,80}$/),
});
export type Credentials = z.infer<typeof credentials>;
export type Registration = z.infer<typeof registration>;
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
	register(data: Registration, ctx: Context): Promise<Session>;
	login(data: Credentials, ctx: Context): Promise<Session>;
	logout(ctx: Context): Promise<Session>;
	rename(name: string, ctx: Context): Promise<Session>;
	acquire(gameId: string, ctx: Context): Promise<Session>;
	close(): void;
}
