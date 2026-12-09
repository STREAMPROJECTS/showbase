import { call, failure } from "./bridge.js";
import { esc, icon } from "./kit.js";

// Profile statistics: time in games, rounds, wins and achievements counted by the Showbase platform.
interface Totals {
	games: number;
	wins: number;
	seconds: number;
	bestRank: number | null;
}
interface GameStats extends Totals {
	gameId: string;
	title: string;
	lastPlayed: string | null;
}
interface Achievement {
	id: string;
	title: string;
	description: string;
	earned: boolean;
	earnedAt: string | null;
}
export interface ProfileStats {
	total: Totals;
	games: GameStats[];
	achievements: Achievement[];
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

export function parseStats(body: unknown): ProfileStats | null {
	const r = rec(body);
	if (!r.total || !Array.isArray(r.games) || !Array.isArray(r.achievements)) return null;
	return {
		total: totals(r.total),
		games: r.games.slice(0, 50).map((g) => ({ ...totals(g), gameId: text(rec(g).gameId, 80), title: text(rec(g).title, 100), lastPlayed: date(rec(g).lastPlayed) })),
		achievements: r.achievements.slice(0, 50).map((a) => {
			const x = rec(a);
			return { id: text(x.id, 40), title: text(x.title, 60), description: text(x.description, 160), earned: x.earned === true, earnedAt: date(x.earnedAt) };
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

const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric" }) : "");

export function statsSection() {
	const head = `<header class="card-head"><h2>${icon("trophy")}Статистика</h2><button class="text-button" type="button" data-act="stats-refresh"${stats.status === "loading" ? " disabled" : ""}>Обновить</button></header>`;
	if (stats.status === "loading" && !stats.data)
		return `<section class="page-card stats-card">${head}<p class="quiet">${icon("circle-notch", "spin")}Загружаем статистику…</p></section>`;
	if (!stats.data)
		return `<section class="page-card stats-card">${head}<p class="quiet">${esc(stats.message || "Статистика загрузится через несколько секунд.")}</p></section>`;
	const { total, games, achievements } = stats.data;
	const tiles = [
		["clock", "Время в играх", playTime(total.seconds)],
		["game-controller", "Сыграно раундов", String(total.games)],
		["trophy", "Побед", String(total.wins)],
		["check", "Лучшее место", total.bestRank ? `${total.bestRank}-е` : "—"],
	]
		.map(([name, label, value]) => `<div class="stat-tile">${icon(name as string)}<b>${esc(value as string)}</b><small>${esc(label as string)}</small></div>`)
		.join("");
	const perGame = games.length
		? `<ul class="stat-games">${games
				.map(
					(g) =>
						`<li><b>${esc(g.title || g.gameId)}</b><span>${g.games} ${g.games % 10 === 1 && g.games % 100 !== 11 ? "раунд" : "раундов"} · ${g.wins} побед · ${esc(playTime(g.seconds))}</span>${g.lastPlayed ? `<small>Последняя игра ${esc(day(g.lastPlayed))}</small>` : ""}</li>`,
				)
				.join("")}</ul>`
		: `<p class="quiet">Сыграйте раунд в комнате Showbase, войдя через Twitch, — результаты появятся здесь.</p>`;
	const earned = achievements.filter((a) => a.earned).length;
	const badges = achievements
		.map(
			(a) =>
				`<li class="achievement${a.earned ? " earned" : ""}"><span class="ach-mark">${icon(a.earned ? "trophy" : "key")}</span><span><b>${esc(a.title)}</b><small>${esc(a.earned && a.earnedAt ? `Получено ${day(a.earnedAt)}` : a.description)}</small></span></li>`,
		)
		.join("");
	return `<section class="page-card stats-card">${head}<div class="stat-tiles">${tiles}</div>${perGame}</section>
	<section class="page-card"><header class="card-head"><h2>Достижения <span class="count">${earned}/${achievements.length}</span></h2></header><ul class="achievements">${badges}</ul></section>`;
}
