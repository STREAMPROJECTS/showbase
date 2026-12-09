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
}
export interface Runtime {
	installed?: boolean;
	running?: boolean;
	online?: boolean;
	localReady?: boolean;
	publicPilot?: boolean;
	closedFieldPilot?: boolean;
	platformReady?: boolean;
	guestOpen?: boolean;
	listed?: boolean;
	hasRoomPassword?: boolean;
	mode?: string;
	modeChosen?: boolean;
	code?: string | null;
	data?: string;
	catalog?: Listing[];
	games?: { id: string; title: string }[];
	gameId?: string;
	gameTitle?: string;
	summary?: string;
	category?: string;
	version?: string;
	bytes?: number;
	participants?: Participant[];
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
		twitch: boolean;
		discovery: boolean;
		library: string[];
		signingIn: boolean;
		signingOut: boolean;
		cloud: boolean;
	};
	streams: { loading: boolean; status: string; items: Stream[] };
	update: { busy: boolean; status: string; pending: string };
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
};
const tones: Record<string, string> = { lotomal: "violet", "wheel-show": "yellow", "showbase.test-game": "sky" };
export const sticker = (id: string) => stickers[id] ?? "identity/stickers/counter.svg";
export const tone = (id: string) => tones[id] ?? "sky";

export const statusLabel = (game: Listing) =>
	game.status === "available" ? "Доступно" : game.status === "development" ? (game.id === "lotomal" ? "Локально в Host" : "В разработке") : "Скоро";

const avatarTones = ["violet", "orange", "sky", "pink", "lime", "yellow", "mint"];
export function avatar(name: string, url: string | null | undefined, id: string, size = "") {
	const index = [...id].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) >>> 0, 7) % avatarTones.length;
	const letter = esc([...name.trim()][0]?.toUpperCase() ?? "?");
	const image =
		url && /^https:\/\/static-cdn\.jtvnw\.net\//.test(url)
			? `<img src="${esc(url)}" alt="" referrerpolicy="no-referrer" loading="lazy">`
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
