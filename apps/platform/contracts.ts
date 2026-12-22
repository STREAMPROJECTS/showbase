import { z } from "zod";
import type { Listing } from "./catalog.js";
export const displayName = z
	.string()
	.trim()
	.min(1)
	.max(40)
	.regex(/^[^\p{Cc}]+$/u)
	// Marks that turn the text around or cannot be seen: with them a nickname looks like somebody else's or like nothing.
	.refine((name) => !/[\u061C\u200B\u200E\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/u.test(name), "В нике есть невидимые знаки.")
	.refine((name) => /[^\p{Z}\p{C}\p{M}\u115F\u1160\u2800\u3164\uFFA0]/u.test(name), "Ник не может быть пустым.");
// The profile's look, as in Steam: avatar, background, frame, accent colour, a title and a short bio.
// An uploaded picture is the only free-form part; everything else is a preset. Achievements in any game
// unlock extra backgrounds, frames and titles (ADR 0030).
export const profileAvatars = {
	twitch: "",
	custom: "",
	fox: "🦊",
	frog: "🐸",
	cat: "🐱",
	panda: "🐼",
	octopus: "🐙",
	unicorn: "🦄",
	penguin: "🐧",
	tiger: "🐯",
	owl: "🦉",
	duck: "🦆",
	bear: "🐻",
	alien: "👾",
	robot: "🤖",
	ghost: "👻",
	dice: "🎲",
	pizza: "🍕",
	cactus: "🌵",
	rocket: "🚀",
	crown: "👑",
} as const;
export type ProfileAvatar = keyof typeof profileAvatars;
export const achievementIds = [
	"first-game",
	"first-win",
	"podium",
	"regular",
	"champion",
	"marathon",
	"host-first",
	"host-regular",
	"host-crowd",
	"host-arena",
] as const;
export type AchievementKey = (typeof achievementIds)[number];
// Rewards: the achievement that opens each extra background and frame.
export const rewardBackgrounds = {
	confetti: "first-game",
	neon: "first-win",
	stage: "host-first",
	lava: "marathon",
	aurora: "regular",
	arena: "host-crowd",
} as const satisfies Record<string, AchievementKey>;
export const profileBackgrounds = [
	"violet",
	"sunset",
	"ocean",
	"forest",
	"night",
	"candy",
	"gold",
	"paper",
	...(Object.keys(rewardBackgrounds) as (keyof typeof rewardBackgrounds)[]),
] as const;
export const rewardFrames = {
	laurel: "podium",
	stars: "champion",
	mic: "host-regular",
	flame: "host-arena",
} as const satisfies Record<string, AchievementKey>;
export const profileFrames = ["none", "double", ...(Object.keys(rewardFrames) as (keyof typeof rewardFrames)[])] as const;
export const profileAccents = ["lime", "yellow", "pink", "sky", "orange", "mint"] as const;
export interface ProfileStyle {
	bio: string;
	background: (typeof profileBackgrounds)[number];
	avatar: ProfileAvatar;
	accent: (typeof profileAccents)[number];
	frame: (typeof profileFrames)[number];
	// An earned achievement shown under the name, or none.
	title: AchievementKey | "";
	// Grows with every uploaded picture; 0 means none was uploaded.
	avatarVersion: number;
}
export const defaultStyle: ProfileStyle = {
	bio: "",
	background: "violet",
	avatar: "twitch",
	accent: "lime",
	frame: "none",
	title: "",
	avatarVersion: 0,
};
const avatarIds = Object.keys(profileAvatars) as [ProfileAvatar, ...ProfileAvatar[]];
const titleIds = ["", ...achievementIds] as const;
export const profileBio = z.string().trim().max(140).regex(/^[^\p{Cc}]*$/u);
export const editProfile = z
	.strictObject({
		name: displayName.optional(),
		bio: profileBio.optional(),
		background: z.enum(profileBackgrounds).optional(),
		avatar: z.enum(avatarIds).optional(),
		accent: z.enum(profileAccents).optional(),
		frame: z.enum(profileFrames).optional(),
		title: z.enum(titleIds).optional(),
	})
	.refine((v) => Object.keys(v).length > 0);
export type ProfileEdit = z.infer<typeof editProfile>;
// Stored values from before a migration, or from an older client, fall back to the defaults.
export const storedStyle = z
	.object({
		bio: profileBio.catch(""),
		background: z.enum(profileBackgrounds).catch("violet"),
		avatar: z.enum(avatarIds).catch("twitch"),
		accent: z.enum(profileAccents).catch("lime"),
		frame: z.enum(profileFrames).catch("none"),
		title: z.enum(titleIds).catch(""),
		avatar_version: z.number().int().nonnegative().catch(0),
	})
	.transform(({ avatar_version, ...style }): ProfileStyle => ({
		...style,
		// A chosen picture that was never uploaded shows the Twitch one.
		avatar: style.avatar === "custom" && !avatar_version ? "twitch" : style.avatar,
		avatarVersion: avatar_version,
	}));
// The uploaded picture's public address on the site; the version makes every upload a new URL.
export const avatarUrl = (origin: string, user: string, version: number) =>
	`${origin}/api/avatar?u=${user}&v=${version}`;
// What others see as the avatar: the Twitch picture, the uploaded one or the chosen preset.
export const picture = (style: ProfileStyle, twitch: string | null | undefined, uploaded?: (version: number) => string) =>
	style.avatar === "twitch"
		? twitch || null
		: style.avatar === "custom"
			? (uploaded?.(style.avatarVersion) ?? twitch) || null
			: profileAvatars[style.avatar];
// The achievement a chosen look still needs, if any. Only changed values are checked: a look stays once chosen.
export function lockedLook(changes: ProfileEdit, earned: ReadonlySet<string>): AchievementKey | undefined {
	const needs = [
		changes.background && changes.background in rewardBackgrounds
			? rewardBackgrounds[changes.background as keyof typeof rewardBackgrounds]
			: undefined,
		changes.frame && changes.frame in rewardFrames ? rewardFrames[changes.frame as keyof typeof rewardFrames] : undefined,
		changes.title || undefined,
	];
	return needs.find((id): id is AchievementKey => id !== undefined && !earned.has(id));
}
// An uploaded avatar: a small still picture, re-encoded by the page before upload.
export const avatarTypes = ["image/webp", "image/jpeg", "image/png"] as const;
export const avatarMaxBytes = 65536;
export const avatarUpload = z.strictObject({
	type: z.enum(avatarTypes),
	data: z.base64().max(Math.ceil(avatarMaxBytes / 3) * 4),
});
// Whose profile to open: a friend or a member of the same clan (or oneself).
export const profileRequest = z.strictObject({ user: z.uuid() });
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
	style?: ProfileStyle;
	picture?: string | null;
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
// Friends and squads (ADR 0025). Both stores enforce the same limits and
// report failures through the shared keys below.
export const socialLimits = {
	friends: 200,
	outgoing: 50,
	incoming: 100,
	squadMembers: 200,
	squadInvites: 50,
	codeMisses: 10,
	codeWindowMs: 600000,
	onlineMs: 90000,
} as const;
// Crockford base32 without I, L, O and U.
export const friendCodeAlphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const friendCode = z
	.string()
	.max(32)
	.transform((raw) =>
		raw
			.replace(/[\s-]/g, "")
			.toUpperCase()
			.replace(/O/g, "0")
			.replace(/[IL]/g, "1"),
	)
	.pipe(z.string().regex(/^[0-9A-HJKMNP-TV-Z]{8}$/));
const socialUser = z.uuid();
const squadName = z
	.string()
	.trim()
	.min(1)
	.max(32)
	.regex(/^[^\p{Cc}‪-‮⁦-⁩]+$/u);
export const friendAction = z.union([
	z.strictObject({ action: z.literal("request"), code: friendCode }),
	z.strictObject({
		action: z.enum(["accept", "decline", "cancel", "remove"]),
		userId: socialUser,
	}),
]);
export const squadAction = z.union([
	z.strictObject({ action: z.literal("create"), name: squadName }),
	z.strictObject({ action: z.enum(["invite", "kick"]), userId: socialUser }),
	z.strictObject({ action: z.enum(["join", "decline"]), squadId: z.uuid() }),
	z.strictObject({ action: z.literal("leave") }),
	z.strictObject({
		action: z.literal("lobby"),
		code: z
			.string()
			.regex(/^[0-9A-F]{8}$/)
			.nullable(),
		gameId: acquisition.shape.gameId.optional(),
	}),
]);
export type FriendAction = z.infer<typeof friendAction>;
export type SquadAction = z.infer<typeof squadAction>;
export type Presence = "online" | "offline";
export interface SocialPerson {
	id: string;
	name: string;
	avatar: string | null;
}
export interface SocialSnapshot {
	me: SocialPerson & { friendCode: string };
	friends: (SocialPerson & {
		status: Presence;
		lastSeen: number | null;
		squadId: string | null;
	})[];
	incoming: (SocialPerson & { at: number })[];
	outgoing: (SocialPerson & { at: number })[];
	squad: null | {
		id: string;
		name: string;
		leaderId: string;
		createdAt: number;
		members: (SocialPerson & { status: Presence; leader: boolean })[];
		invited: { id: string; name: string }[];
		lobby: null | { code: string; gameId: string | null; sharedAt: number };
	};
	squadInvites: {
		squadId: string;
		name: string;
		from: { id: string; name: string };
		at: number;
	}[];
	limits: { friends: number; squadMembers: number };
}
// The SQL functions in social.sql raise exactly these keys as messages.
const socialFailures = {
	invalid: [400, "Проверьте параметры запроса."],
	code_not_found: [404, "Код не найден."],
	self: [400, "Это ваш собственный код друга."],
	already_friends: [409, "Вы уже друзья."],
	friend_limit: [409, `Достигнут лимит в ${socialLimits.friends} друзей.`],
	their_friend_limit: [409, "У этого пользователя уже максимум друзей."],
	outgoing_limit: [
		409,
		"Слишком много неотвеченных заявок. Отмените часть, чтобы отправить новую.",
	],
	incoming_limit: [409, "Пользователь сейчас не может принять новые заявки."],
	too_many_codes: [429, "Слишком много попыток ввода кода. Повторите позже."],
	no_request: [404, "Заявка не найдена."],
	in_squad: [409, "Сначала выйдите из текущего клана."],
	no_squad: [409, "Сначала создайте клан или вступите в него."],
	not_friend: [403, "Пригласить в клан можно только друга."],
	squad_full: [
		409,
		`В клане уже ${socialLimits.squadMembers} участников.`,
	],
	invite_limit: [409, "У клана слишком много неотвеченных приглашений."],
	no_invite: [404, "Приглашение не найдено."],
	not_leader: [403, "Это может сделать только лидер клана."],
	name_taken: [409, "Такой клан уже есть. Придумайте другое название."],
} as const satisfies Record<string, readonly [number, string]>;
export type SocialFailure = keyof typeof socialFailures;
export const isSocialFailure = (key: unknown): key is SocialFailure =>
	typeof key === "string" && Object.hasOwn(socialFailures, key);
export function socialError(key: SocialFailure) {
	const [status, message] = socialFailures[key];
	return new PlatformError(status, message);
}
// Player statistics (ADR 0026). stats.sql repeats these numbers.
export const statsLimits = {
	// A ticket is reused while younger than this, so every handed-out ticket
	// stays valid for at least twelve more hours.
	ticketReuseMs: 12 * 3600000,
	ticketTtlMs: 24 * 3600000,
	ticketsPerUser: 100,
	playersPerRequest: 80,
	maxSeconds: 14400,
	// Per organizer within the last hour.
	roundsPerHour: 240,
	playersPerHour: 30000,
	// Rounds older than every ticket that could still count are pruned.
	retentionMs: 25 * 3600000,
} as const;
const roomCode = z.string().regex(/^[A-F0-9]{8}$/);
const playedSeconds = z.number().int().min(0).max(statsLimits.maxSeconds);
export const playTicketInput = z.strictObject({ room: roomCode });
export const roundResults = z.strictObject({
	room: roomCode,
	device: z.string().regex(/^[a-f0-9]{64}$/),
	gameId: acquisition.shape.gameId,
	round: z
		.string()
		.min(1)
		.max(120)
		.regex(/^[^\p{Cc}]+$/u),
	seconds: playedSeconds,
	// Game modules may add fields to a player entry; only these four are read.
	players: z
		.array(
			z.object({
				ticket: z.uuid().transform((id) => id.toLowerCase()),
				won: z.boolean(),
				rank: z
					.number()
					.int()
					.min(1)
					.max(1000)
					.nullish()
					.transform((rank) => rank ?? null),
				seconds: playedSeconds,
			}),
		)
		.min(1)
		.max(statsLimits.playersPerRequest),
});
export type RoundResults = z.infer<typeof roundResults>;
export interface PlayTicket {
	ticket: string;
	/** The same for this account in this room as long as the room exists; the ticket is renewed after twelve hours. */
	person: string;
	name: string;
	avatar: string | null;
}
/** Names an account inside one room only: it says nothing about the account in another room. */
export const personOf = async (room: string, user: string) =>
	Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`showbase-person/${room}/${user}`))).toString("hex");
export interface StatsTotals {
	games: number;
	wins: number;
	seconds: number;
	bestRank: number | null;
}
// Rounds this account ran as the organizer and the most players one of them had.
export interface HostTotals {
	rounds: number;
	bestCrowd: number;
}
export interface AchievementView {
	id: string;
	title: string;
	description: string;
	earned: boolean;
	earnedAt: string | null;
}
// One game in the profile, as in Steam: its own totals and its own achievements.
export interface GameView extends StatsTotals {
	gameId: string;
	title: string;
	hosted: number;
	bestCrowd: number;
	lastPlayed: string;
	achievements: AchievementView[];
}
export interface ProfileStats {
	total: StatsTotals;
	games: GameView[];
}
// Another person's profile as their friends see it, as in Steam: the look, games and achievements,
// friends and clan. Never the friend code, the library of private details or anything about devices.
export interface PersonProfile {
	id: string;
	name: string;
	avatar: string | null;
	style: Omit<ProfileStyle, "avatar" | "avatarVersion">;
	online: boolean;
	friends: number;
	squad: string | null;
	library: string[];
	stats: ProfileStats;
}
// Anyone's profile on the site, as Steam's public profile: no sign-in needed (profile-public.sql). The name,
// the picture, the look, the clan and the games with achievements; never friends, presence or private details.
export interface PublicProfile {
	id: string;
	name: string;
	avatar: string | null;
	style: Omit<ProfileStyle, "avatar" | "avatarVersion">;
	squad: string | null;
	stats: ProfileStats;
}
// The SQL functions in stats.sql raise exactly these keys as messages.
const statsFailures = {
	invalid: [400, "Проверьте результаты раунда."],
	ticket_limit: [
		429,
		"Слишком много комнат за сутки. Повторите вход в комнату позже.",
	],
	device: [403, "Это устройство не подтверждено для этой комнаты."],
	game: [404, "Игра не найдена в каталоге."],
	round_mismatch: [409, "Этот раунд уже записан для другой игры."],
	organizer_limit: [
		429,
		"Слишком много результатов за час. Повторите отправку позже.",
	],
} as const satisfies Record<string, readonly [number, string]>;
export type StatsFailure = keyof typeof statsFailures;
export const isStatsFailure = (key: unknown): key is StatsFailure =>
	typeof key === "string" && Object.hasOwn(statsFailures, key);
export function statsError(key: StatsFailure) {
	const [status, message] = statsFailures[key];
	return new PlatformError(status, message);
}
export interface PlatformStore {
	games(): Promise<Listing[]>;
	lobbies(): Promise<Lobby[]>;
	session(ctx: Context): Promise<Session>;
	logout(ctx: Context): Promise<Session>;
	// The person's own account and everything kept about it; there is no way back.
	deleteAccount(ctx: Context): Promise<Session>;
	editProfile(changes: ProfileEdit, ctx: Context): Promise<Session>;
	// Stores a checked picture (see avatar.ts) and makes it the profile's avatar.
	setAvatar(image: { type: (typeof avatarTypes)[number]; bytes: Buffer }, ctx: Context): Promise<Session>;
	// Anyone may load an uploaded picture by the account id: it is shown to friends and in game rooms.
	avatar(user: string): Promise<{ type: string; bytes: Buffer } | null>;
	acquire(gameId: string, ctx: Context): Promise<Session>;
	social(ctx: Context): Promise<SocialSnapshot>;
	friends(args: FriendAction, ctx: Context): Promise<SocialSnapshot>;
	squads(args: SquadAction, ctx: Context): Promise<SocialSnapshot>;
	issueTicket(room: string, ctx: Context): Promise<PlayTicket>;
	recordResults(
		args: RoundResults,
		ctx: Context,
	): Promise<{ recorded: number }>;
	profileStats(ctx: Context): Promise<ProfileStats>;
	// Only for oneself, friends and members of the same clan; anyone else gets 403.
	profileOf(user: string, ctx: Context): Promise<PersonProfile>;
	// Public: anyone, signed in or not; an unknown id gets 404.
	publicProfile(user: string): Promise<PublicProfile>;
	close(): void;
}
