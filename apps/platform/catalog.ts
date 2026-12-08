import { z } from "zod";

export const gameSchema = z.object({
	id: z.string().regex(/^[a-z0-9.-]{1,80}$/),
	title: z.string().min(1).max(100),
	tagline: z.string().max(180),
	description: z.string().max(2000),
	status: z.enum(["available", "development", "soon"]),
	category: z.string().min(1).max(80),
	free: z.boolean(),
	version: z.string().max(40),
	cover: z.string().regex(/^\/art\/[a-z0-9.-]+\.webp$/),
	developer: z.string().max(80),
	players: z.string().max(80),
});
export type Listing = z.infer<typeof gameSchema>;

// Publication metadata only. Versions with playable rules are installed on the Host.
export const diagnosticModule = gameSchema.parse({
	id: "showbase.test-game",
	title: "Счётчик",
	tagline: "Один раунд, общий счёт и личный экран каждого игрока.",
	description:
		"Диагностический модуль Showbase. Ведущий открывает раунд, игроки добавляют очки со своих устройств, а зрители следят за счётом. Подходит для проверки браузеров, приглашений, OBS и восстановления связи перед мероприятием.",
	status: "available",
	free: true,
	category: "Диагностика",
	version: "0.1.0",
	cover: "/art/counter.webp",
	developer: "Showbase",
	players: "От 1 игрока",
});

export const catalog = gameSchema.array().parse([
	{
		id: "lotomal",
		title: "Lotomal",
		tagline: "Числа, карточки и живой ведущий.",
		description:
			"Настольное лото с живым ведущим. Установите модуль в Showbase Host, чтобы проводить локальные раунды с карточками, ручным вводом чисел и экраном для OBS. Публичные комнаты проходят закрытую проверку.",
		status: "development",
		free: false,
		category: "Лото",
		version: "0.1.1",
		cover: "/art/lotomal.webp",
		developer: "Showbase",
		players: "Игроки и зрители",
	},
	{
		id: "wheel-show",
		title: "Барабан",
		tagline: "Три игрока, слово и барабан.",
		description:
			"Будущий формат шоу со словами. Игроки открывают буквы, ведущий управляет очередностью и раундами. Пакет для Showbase пока не опубликован.",
		status: "soon",
		free: false,
		category: "Слова",
		version: "",
		cover: "/art/wheel.webp",
		developer: "Showbase",
		players: "3 игрока",
	},
]);

// Older directory rows can retain a retired module or an earlier title; the public name never uses the TV show title (docs/PRODUCT.md).
export function storefrontGames(rows: Listing[]) {
	return rows.filter(row => row.id !== diagnosticModule.id).map(row =>
		row.id === "wheel-show" && (row.title === "Wheel Show" || row.title === "Поле чудес") ? { ...row, title: "Барабан" } : row);
}
