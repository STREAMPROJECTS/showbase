import type {
	AchievementView,
	GameView,
	HostTotals,
	ProfileStats,
	StatsTotals,
} from "./contracts.js";

// Achievements belong to a game, as in Steam: every game has the same list, earned from that
// game's own totals. Players earn the first six, organizers the last four. Both stores grant them
// when a counted round first crosses the threshold; stats-games.sql repeats the same thresholds.
type Reached = { player: StatsTotals; host: HostTotals };
export const achievements = [
	{
		id: "first-game",
		title: "Я только посмотреть",
		description: "Сыграть первый раунд.",
		earned: (t: Reached) => t.player.games >= 1,
	},
	{
		id: "first-win",
		title: "Новичкам везёт",
		description: "Выиграть раунд.",
		earned: (t: Reached) => t.player.wins >= 1,
	},
	{
		id: "podium",
		title: "Почти чемпион",
		description: "Занять место с первого по третье.",
		earned: (t: Reached) =>
			t.player.bestRank !== null && t.player.bestRank <= 3,
	},
	{
		id: "regular",
		title: "Свой человек",
		description: "Сыграть 10 раундов.",
		earned: (t: Reached) => t.player.games >= 10,
	},
	{
		id: "champion",
		title: "Гроза стримов",
		description: "Выиграть 10 раундов.",
		earned: (t: Reached) => t.player.wins >= 10,
	},
	{
		id: "marathon",
		title: "Ещё одну и спать",
		description: "Провести в игре 1 час.",
		earned: (t: Reached) => t.player.seconds >= 3600,
	},
	{
		id: "host-first",
		title: "Первый эфир",
		description: "Провести первый раунд как ведущий.",
		earned: (t: Reached) => t.host.rounds >= 1,
	},
	{
		id: "host-regular",
		title: "Голос барабана",
		description: "Провести 10 раундов как ведущий.",
		earned: (t: Reached) => t.host.rounds >= 10,
	},
	{
		id: "host-crowd",
		title: "Полный зал",
		description: "Провести раунд, в котором сыграли 10 человек.",
		earned: (t: Reached) => t.host.bestCrowd >= 10,
	},
	{
		id: "host-arena",
		title: "Аншлаг",
		description: "Провести раунд, в котором сыграли 50 человек.",
		earned: (t: Reached) => t.host.bestCrowd >= 50,
	},
] as const;
export type AchievementId = (typeof achievements)[number]["id"];
// contracts.ts lists the same ids for profile titles and rewards; a test keeps the lists equal.
export function lookLockedMessage(id: string) {
	const title = achievements.find((a) => a.id === id)?.title ?? id;
	return `Это оформление откроется с достижением «${title}».`;
}

export function totals(rows: readonly StatsTotals[]): StatsTotals {
	let bestRank: number | null = null;
	for (const row of rows)
		if (row.bestRank !== null && (bestRank === null || row.bestRank < bestRank))
			bestRank = row.bestRank;
	return {
		games: rows.reduce((sum, row) => sum + row.games, 0),
		wins: rows.reduce((sum, row) => sum + row.wins, 0),
		seconds: rows.reduce((sum, row) => sum + row.seconds, 0),
		bestRank,
	};
}

// Builds the public profile view from stored rows: one card per game played or hosted,
// each with its own statistics and achievements. Times arrive as epoch ms.
export function profileView(
	games: readonly (Omit<GameView, "lastPlayed" | "achievements"> & {
		lastPlayed: number;
	})[],
	earned: readonly { gameId: string; id: string; earnedAt: number }[],
): ProfileStats {
	const rows = games.map((row): GameView => {
		const at = new Map(
			earned
				.filter((e) => e.gameId === row.gameId)
				.map((e) => [e.id, e.earnedAt]),
		);
		return {
			gameId: row.gameId,
			title: row.title,
			games: row.games,
			wins: row.wins,
			seconds: row.seconds,
			bestRank: row.bestRank,
			hosted: row.hosted,
			bestCrowd: row.bestCrowd,
			lastPlayed: new Date(row.lastPlayed).toISOString(),
			achievements: achievements.map((a): AchievementView => {
				const when = at.get(a.id);
				return {
					id: a.id,
					title: a.title,
					description: a.description,
					earned: when !== undefined,
					earnedAt: when === undefined ? null : new Date(when).toISOString(),
				};
			}),
		};
	});
	return { total: totals(rows), games: rows };
}
