import { call, failure } from "./bridge.js";

// Profile statistics counted by the Showbase platform, one card per game as in Steam:
// time, rounds, wins, rounds run as the organizer, and the game's own achievements (shown by profile.ts).
interface Totals {
	games: number;
	wins: number;
	seconds: number;
	bestRank: number | null;
}
interface Achievement {
	id: string;
	title: string;
	description: string;
	earned: boolean;
	earnedAt: string | null;
}
interface GameStats extends Totals {
	gameId: string;
	title: string;
	hosted: number;
	bestCrowd: number;
	lastPlayed: string | null;
	achievements: Achievement[];
}
export interface ProfileStats {
	total: Totals;
	games: GameStats[];
}

export const stats: { status: "idle" | "loading" | "ok" | "error" | "unavailable"; data: ProfileStats | null; account: string; message: string; loaded: number } = {
	status: "idle",
	data: null,
	account: "",
	message: "",
	loaded: 0,
};

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
const rank = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null);
const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
const date = (v: unknown) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? v : null);
const totals = (v: unknown): Totals => {
	const r = rec(v);
	return { games: num(r.games), wins: num(r.wins), seconds: num(r.seconds), bestRank: rank(r.bestRank) };
};

const achievement = (a: unknown): Achievement => {
	const x = rec(a);
	return { id: text(x.id, 40), title: text(x.title, 60), description: text(x.description, 160), earned: x.earned === true, earnedAt: date(x.earnedAt) };
};
export function parseStats(body: unknown): ProfileStats | null {
	const r = rec(body);
	if (!r.total || !Array.isArray(r.games)) return null;
	return {
		total: totals(r.total),
		games: r.games.slice(0, 50).map((g) => {
			const x = rec(g);
			return {
				...totals(g),
				gameId: text(x.gameId, 80),
				title: text(x.title, 100),
				hosted: num(x.hosted),
				bestCrowd: num(x.bestCrowd),
				lastPlayed: date(x.lastPlayed),
				achievements: (Array.isArray(x.achievements) ? x.achievements : []).slice(0, 40).map(achievement),
			};
		}),
	};
}

export async function loadStats(account: string, render: () => void, force = false) {
	if (!account) {
		Object.assign(stats, { status: "idle", data: null, account: "" });
		return;
	}
	if (stats.account !== account) Object.assign(stats, { status: "idle", data: null, account });
	if (stats.status === "loading" || (!force && stats.status === "ok" && Date.now() - stats.loaded < 30000)) return;
	stats.status = "loading";
	render();
	try {
		const result = await call<{ status: number; body: unknown }>("platform", { method: "GET", path: "/api/profile-stats" });
		if (stats.account !== account) return;
		const data = result.status === 200 ? parseStats(result.body) : null;
		if (data) Object.assign(stats, { status: "ok", data, loaded: Date.now() });
		else if ([404, 501, 503].includes(result.status)) Object.assign(stats, { status: "unavailable", message: "Статистика появится после обновления сервера." });
		else Object.assign(stats, { status: "error", message: text(rec(result.body).error, 200) || "Не удалось загрузить статистику." });
	} catch (error) {
		Object.assign(stats, { status: "error", message: failure(error) });
	}
	render();
}

export function playTime(seconds: number) {
	const hours = Math.floor(seconds / 3600);
	const minutes = Math.floor((seconds % 3600) / 60);
	if (hours) return `${hours} ч ${minutes} мин`;
	return minutes ? `${minutes} мин` : seconds ? "меньше минуты" : "0 мин";
}
