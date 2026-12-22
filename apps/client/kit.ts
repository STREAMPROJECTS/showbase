// Shapes the Host bridge sends, and small rendering helpers shared by every screen.
export interface Listing {
	id: string;
	title: string;
	tagline?: string;
	description?: string;
	status?: "available" | "development" | "soon";
	category?: string;
	version?: string;
	developer?: string;
	players?: string;
	free?: boolean;
	bytes?: number;
}
export interface Participant {
	id: string;
	name: string;
	role: string;
	/** How the guest is connected (apps/host-cli/connections.ts); nothing for a page on this computer. */
	path?: "direct" | "turn" | "relay";
	rtt?: number;
	drops?: number;
	/** Operators only: whether the person is in the room now. */
	online?: boolean;
}
export interface Waiting {
	id: string;
	name: string;
	role: string;
	state: "connecting" | "lost" | "failed";
	reason?: "silent" | "player" | "host" | "network" | "full";
	minutes: number;
}
export interface Runtime {
	installed?: boolean;
	running?: boolean;
	/** The room process crashed and is starting again on the same data: the lobby stays open. */
	recovering?: boolean;
	online?: boolean;
	localReady?: boolean;
	publicPilot?: boolean;
	closedFieldPilot?: boolean;
	platformReady?: boolean;
	guestOpen?: boolean;
	/** The lobby is in the open list of the site and of this program. */
	listed?: boolean;
	/** The game has one link for everybody: entering by code is no choice of the organizer. */
	codeAlways?: boolean;
	hasRoomPassword?: boolean;
	mode?: string;
	modeChosen?: boolean;
	code?: string | null;
	data?: string;
	catalog?: Listing[];
	games?: { id: string; title: string; version?: string; installed?: boolean }[];
	gameId?: string;
	gameTitle?: string;
	summary?: string;
	category?: string;
	version?: string;
	bytes?: number;
	participants?: Participant[];
	/** People the organizer gave a part of the controls to, in the room now or not. */
	operators?: Participant[];
	/** A lobby with test players: nothing of it is published or kept. */
	rehearsal?: boolean;
	/** Closed lobbies still on the disk; they go by themselves after `days`. */
	past?: { count: number; bytes: number; days: number };
	/** Finished rounds the site has not counted in the profiles yet. */
	unsent?: number;
	/** The one permanent address of the OBS scene; empty when the local site is not running. */
	scene?: string;
	/** Guests who are not in the room now: on their way in, gone, or refused with a reason. */
	waiting?: Waiting[];
	/** «Готовность к эфиру» of a running lobby (apps/desktop/readiness.mjs). */
	readiness?: { checking: boolean; items: { id: string; status: "ok" | "info" | "warn" | "fail"; title: string; text: string }[] } | null;
	pairingId?: string;
}
export interface Stream {
	login?: string;
	name?: string;
	title?: string;
	viewers?: number;
	language?: string;
	thumbnail?: string;
	avatar?: string;
	gameId?: string;
	roomCode?: string;
}
export interface Model {
	host: { version: string; build: string; preview: boolean; lab: boolean; site: string };
	runtime: Runtime;
	acknowledged: boolean;
	busy: boolean;
	stopped: boolean;
	notice: string;
	events: string[];
	account: {
		id: string;
		name: string;
		avatar: string;
		style?: { bio?: string; background?: string; avatar?: string; accent?: string; frame?: string; title?: string; avatarVersion?: number };
		twitch: boolean;
		twitchAvatar?: string;
		discovery: boolean;
		library: string[];
		signingIn: boolean;
		signingOut: boolean;
		cloud: boolean;
	};
	streams: { loading: boolean; status: string; items: Stream[] };
	update: { busy: boolean; status: string; pending: string; installing?: boolean };
	autostart: { available: boolean; enabled: boolean };
}

const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, (c) => entities[c] ?? c);
export const icon = (name: string, cls = "") =>
	`<svg class="icon${cls ? ` ${cls}` : ""}" aria-hidden="true"><use href="identity/icons.svg#${name}"></use></svg>`;
export const attr = (name: string, on: boolean) => (on ? ` ${name}` : "");

const stickers: Record<string, string> = {
	lotomal: "identity/stickers/lotomal.webp",
	"wheel-show": "identity/stickers/wheel.svg",
	"quiz-board": "identity/stickers/quiz.svg",
	"poker-table": "identity/stickers/poker.svg",
};
export const sticker = (id: string) => stickers[id] ?? "identity/stickers/counter.svg";
// Every game sits on the same backdrop, so the shelf reads as one even row.
export const tone = (_id: string) => "violet";

export const statusLabel = (game: Listing) =>
	game.status === "available" ? "Доступно" : game.status === "development" ? (game.id === "lotomal" ? "Локально в Host" : "В разработке") : "Скоро";

// Profile look presets; apps/platform/contracts.ts keeps the same lists (tests/profile-style.test.ts).
export const profileAvatars: Record<string, string> = {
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
};
export const profileBackgrounds: [string, string][] = [
	["violet", "Фиолетовый"],
	["sunset", "Закат"],
	["ocean", "Океан"],
	["forest", "Лес"],
	["night", "Ночь"],
	["candy", "Конфета"],
	["gold", "Золото"],
	["paper", "Бумага"],
	["confetti", "Конфетти"],
	["neon", "Неон"],
	["stage", "Сцена"],
	["lava", "Лава"],
	["aurora", "Сияние"],
	["arena", "Арена"],
];
// Rewards: the achievement (in any game) that opens a background or a frame; contracts.ts keeps the same map.
export const rewardBackgrounds: Record<string, string> = {
	confetti: "first-game",
	neon: "first-win",
	stage: "host-first",
	lava: "marathon",
	aurora: "regular",
	arena: "host-crowd",
};
export const profileFrames: [string, string][] = [
	["none", "Без рамки"],
	["double", "Двойная"],
	["laurel", "Лавры"],
	["stars", "Звёзды"],
	["mic", "Микрофон"],
	["flame", "Пламя"],
];
export const rewardFrames: Record<string, string> = {
	laurel: "podium",
	stars: "champion",
	mic: "host-regular",
	flame: "host-arena",
};
export const profileAccents: [string, string][] = [
	["lime", "Лайм"],
	["yellow", "Жёлтый"],
	["pink", "Розовый"],
	["sky", "Голубой"],
	["orange", "Оранжевый"],
	["mint", "Мятный"],
];
// A preset avatar is a short emoji: no ASCII at all.
export const presetAvatar = (value: string | null | undefined) =>
	Boolean(value) && String(value).length <= 8 && [...String(value)].every((ch) => ch.charCodeAt(0) > 127);

// A picture uploaded to the Showbase site, at its versioned address (the page policy allows only this build's site).
export const uploadedAvatar = (value: string | null | undefined) =>
	/^https?:\/\/[a-z0-9.:-]+\/api\/avatar\?u=[0-9a-f-]{36}&v=[1-9][0-9]{0,8}$/.test(String(value ?? ""));
const avatarTones = ["violet", "orange", "sky", "pink", "lime", "yellow", "mint"];
export function avatar(name: string, url: string | null | undefined, id: string, size = "") {
	const index = [...id].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) >>> 0, 7) % avatarTones.length;
	const letter = esc([...name.trim()][0]?.toUpperCase() ?? "?");
	const image =
		url && (/^https:\/\/static-cdn\.jtvnw\.net\//.test(url) || uploadedAvatar(url))
			? `<img src="${esc(url)}" alt="" referrerpolicy="no-referrer" loading="lazy">`
			: presetAvatar(url)
				? `<span class="emoji">${esc(url)}</span>`
				: "";
	return `<span class="avatar${size ? ` ${size}` : ""}" data-tone="${avatarTones[index]}" aria-hidden="true">${image || letter}</span>`;
}

export function ago(at: number | null | undefined) {
	if (!at) return "давно не заходил(а)";
	const minutes = Math.max(0, Math.round((Date.now() - at) / 60000));
	if (minutes < 2) return "только что";
	if (minutes < 60) return `${minutes} мин назад`;
	const hours = Math.round(minutes / 60);
	if (hours < 24) return `${hours} ч назад`;
	return `${Math.round(hours / 24)} дн назад`;
}

export const plural = (n: number, one: string, few: string, many: string) => {
	const tail = n % 100;
	if (tail >= 11 && tail <= 14) return many;
	const last = n % 10;
	return last === 1 ? one : last >= 2 && last <= 4 ? few : many;
};

export function size(bytes: number | undefined) {
	if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return "";
	if (bytes < 1024) return `${bytes} Б`;
	if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} КБ`;
	return `${(bytes / 1024 / 1024).toFixed(1).replace(".", ",")} МБ`;
}

export const pixelCode = (code: string) => (code.length === 8 ? `${code.slice(0, 4)} ${code.slice(4)}` : code);
