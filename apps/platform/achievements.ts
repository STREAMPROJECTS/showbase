import type {
	AchievementView,
	GameStats,
	ProfileStats,
	StatsTotals,
} from "./contracts.js";

// Achievements are defined once here. Both stores grant them when a counted
// round first crosses the threshold; stats.sql repeats the same thresholds.
export const achievements = [
	{
		id: "first-game",
		title: "Первая игра",
		description: "Сыграть первый раунд.",
		earned: (t: StatsTotals) => t.games >= 1,
	},
	{
		id: "first-win",
		title: "Первая победа",
		description: "Выиграть раунд.",
		earned: (t: StatsTotals) => t.wins >= 1,
	},
	{
		id: "podium",
		title: "Пьедестал",
		description: "Занять место с первого по третье.",
		earned: (t: StatsTotals) => t.bestRank !== null && t.bestRank <= 3,
	},
	{
		id: "regular",
		title: "Завсегдатай",
		description: "Сыграть 10 раундов.",
		earned: (t: StatsTotals) => t.games >= 10,
	},
	{
		id: "champion",
		title: "Чемпион",
		description: "Выиграть 10 раундов.",
		earned: (t: StatsTotals) => t.wins >= 10,
	},
	{
		id: "marathon",
		title: "Марафонец",
		description: "Провести в играх 1 час.",
		earned: (t: StatsTotals) => t.seconds >= 3600,
	},
] as const;
export type AchievementId = (typeof achievements)[number]["id"];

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

// Builds the public profile view from stored rows. Times arrive as epoch ms.
export function profileView(
	games: readonly (Omit<GameStats, "lastPlayed"> & { lastPlayed: number })[],
	earned: readonly { id: string; earnedAt: number }[],
): ProfileStats {
	const rows = games.map((row) => ({
		gameId: row.gameId,
		title: row.title,
		games: row.games,
		wins: row.wins,
		seconds: row.seconds,
		bestRank: row.bestRank,
		lastPlayed: new Date(row.lastPlayed).toISOString(),
	}));
	const at = new Map(earned.map((row) => [row.id, row.earnedAt]));
	return {
		total: totals(rows),
		games: rows,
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
}
