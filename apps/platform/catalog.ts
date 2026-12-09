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
			"Русское лото для стрима с живым ведущим. Стример запускает игру в Showbase на своём компьютере — он же и сервер игры, сайт Showbase только помогает игрокам его найти. Зрители заходят по одной ссылке с телефона или компьютера, входят через Twitch и получают свою карточку: 15 чисел от 1 до 90.\n\nВедущий тянет бочонки на своём экране или поручает это оператору. Каждое выпавшее число появляется у всех игроков и на сцене OBS, а отмечать его на карточке каждый игрок должен сам: зевнул — пропустил. Кто первым закроет все 15 чисел, забирает раунд.\n\nПока лобби набирается, сцена OBS показывает код комнаты и кто уже зашёл, во время игры — последний бочонок и все выпавшие числа. Пока ждут начала, игроки выбирают, чем закрашивать числа: готовые стили или свой. Победы и достижения попадают в профиль Showbase. Очки виртуальные: без ставок и денежных призов.",
		status: "available",
		free: false,
		category: "Лото",
		version: "0.2.1",
		cover: "/art/lotomal.webp",
		developer: "Showbase",
		players: "Игроки и зрители",
	},
	{
		id: "wheel-show",
		title: "Поле чудес",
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
	{
		id: "quiz-board",
		title: "Своя кнопка",
		tagline: "Табло тем, цена вопроса и кто первым жмёт кнопку.",
		description:
			"Викторина для стрима, совместимая с пакетами «Своей игры» (SIGame, формат .siq Владимира Хиля). Ведущий загружает любой пак со своего компьютера — тысячи паков уже собраны сообществом — или играет демо-пак. Картинки, звук и видео из пака показываются игрокам и на сцене OBS.\n\nТри режима. «Классика»: до 8 игроков за столом жмут кнопку на телефоне, ведущий принимает или отклоняет ответ, работают вопросы со ставкой, «кот в мешке», вопросы без риска и финальный раунд со ставками. «Весь чат»: на вопрос отвечают все зрители сразу, ответы проверяются автоматически, а ведущий может засчитать похожие. «Блиц»: вопросы идут подряд на время, без ведущего за кнопкой.\n\nЗрители заходят по одной ссылке и входят через Twitch. Игра идёт на компьютере ведущего, паки остаются у него. Очки виртуальные: без ставок на деньги и призов.",
		status: "available",
		free: false,
		category: "Викторина",
		version: "0.1.0",
		cover: "/art/quiz.webp",
		developer: "Paracetamol",
		players: "До 8 за столом, зрители — без ограничений",
	},
]);

// Older directory rows can retain a retired module or its original working title.
export function storefrontGames(rows: Listing[]) {
	return rows.filter(row => row.id !== diagnosticModule.id).map(row =>
		row.id === "wheel-show" && row.title === "Wheel Show" ? { ...row, title: "Поле чудес" } : row);
}
