import { call, failure } from "./bridge.js";
import { esc, icon, plural, sticker } from "./kit.js";

// Profile statistics counted by the Showbase platform, one card per game as in Steam:
// time, rounds, wins, rounds run as the organizer, and the game's own achievements.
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

const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric" }) : "");

export function statsSection() {
	const head = `<header class="card-head"><h2>${icon("trophy")}Статистика</h2><button class="text-button" type="button" data-act="stats-refresh"${stats.status === "loading" ? " disabled" : ""}>Обновить</button></header>`;
	if (stats.status === "loading" && !stats.data)
		return `<section class="page-card stats-card">${head}<p class="quiet">${icon("circle-notch", "spin")}Загружаем статистику…</p></section>`;
	if (!stats.data)
		return `<section class="page-card stats-card">${head}<p class="quiet">${esc(stats.message || "Статистика загрузится через несколько секунд.")}</p></section>`;
	const { total, games } = stats.data;
	const tiles = [
		["clock", "Время в играх", playTime(total.seconds)],
		["game-controller", "Сыграно раундов", String(total.games)],
		["trophy", "Побед", String(total.wins)],
		["check", "Лучшее место", total.bestRank ? `${total.bestRank}-е` : "—"],
	]
		.map(([name, label, value]) => `<div class="stat-tile">${icon(name as string)}<b>${esc(value as string)}</b><small>${esc(label as string)}</small></div>`)
		.join("");
	// One card per game, as in Steam: its own numbers and its own achievements.
	const perGame = games.length
		? games.map(gameCard).join("")
		: `<section class="page-card"><p class="quiet">Сыграйте раунд в комнате Showbase, войдя через Twitch, — тут появится карточка игры с её достижениями.</p></section>`;
	return `<section class="page-card stats-card">${head}<div class="stat-tiles">${tiles}</div></section>${perGame}`;
}

function gameCard(g: GameStats) {
	const facts = [
		`${g.games} ${plural(g.games, "раунд", "раунда", "раундов")}`,
		`${g.wins} ${plural(g.wins, "победа", "победы", "побед")}`,
		playTime(g.seconds),
		...(g.bestRank ? [`лучшее место ${g.bestRank}-е`] : []),
	];
	const host = g.hosted ? `<p class="stat-host">${icon("broadcast")}Ведущий: ${g.hosted} ${plural(g.hosted, "раунд", "раунда", "раундов")} · рекорд зала ${g.bestCrowd}</p>` : "";
	const earned = g.achievements.filter((a) => a.earned).length;
	const badges = g.achievements
		.map(
			(a) =>
				`<li class="achievement${a.earned ? " earned" : ""}"><span class="ach-mark">${icon(a.earned ? "trophy" : "key")}</span><span><b>${esc(a.title)}</b><small>${esc(a.earned && a.earnedAt ? `${a.description} · ${day(a.earnedAt)}` : a.description)}</small></span></li>`,
		)
		.join("");
	return `<section class="page-card stat-game">
		<header class="stat-game-head"><span class="rail-thumb" data-tone="violet"><img src="${sticker(g.gameId)}" alt=""></span><div><h2>${esc(g.title || g.gameId)}</h2><small>${g.lastPlayed ? `Последний раз ${esc(day(g.lastPlayed))}` : ""}</small></div></header>
		<p class="stat-facts">${facts.map(esc).join(" · ")}</p>${host}
		<h3 class="ach-head">Достижения <span class="count">${earned}/${g.achievements.length}</span></h3>
		<ul class="achievements">${badges}</ul>
	</section>`;
}

// Achievements earned in any game, by id with their titles: they unlock profile rewards and titles.
// Every game has the same list, so the first game that knows a title names it.
export function achievementTitles() {
	const all = new Map<string, { title: string; earned: boolean }>();
	for (const game of stats.data?.games ?? [])
		for (const a of game.achievements) {
			const known = all.get(a.id);
			all.set(a.id, { title: known?.title || a.title, earned: Boolean(known?.earned) || a.earned });
		}
	return all;
}
