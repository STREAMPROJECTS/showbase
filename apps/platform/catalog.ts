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
		// Inside the free Showbase Host.
		free: true,
		category: "Лото",
		version: "0.3.0",
		cover: "/art/lotomal.webp",
		developer: "Showbase",
		players: "До 1000 игроков",
	},
	{
		id: "wheel-show",
		title: "Поле чудес",
		tagline: "Три игрока, слово и барабан.",
		description:
			"Шоу со словами для стрима. На табло спрятано слово, ведущий читает задание, а трое игроков по очереди крутят барабан и открывают буквы. За каждую букву идут очки, «банкрот» их сжигает, «плюс» открывает любую букву, за три буквы подряд выносят две шкатулки.\n\nИгра идёт как на телевидении: три тура, финал победителей и суперигра с минутой на слово. Слова ведущий загадывает сам, готовит списком заранее или берёт готовые с заданиями.\n\nЗрители заходят по одной ссылке и просятся за барабан, ведущий выбирает троих или сажает случайных. Игроку без телефона хватит имени: его ответы вводит ведущий. Барабан крутится на экране или стоит настоящий. Для эфира есть сцена OBS с табло, барабаном и счётом. Очки виртуальные: без ставок и денежных призов.",
		status: "available",
		// Inside the free Showbase Host.
		free: true,
		category: "Слова",
		version: "0.1.0",
		cover: "/art/wheel.webp",
		developer: "Showbase",
		players: "3 игрока и зрители",
	},
	{
		id: "quiz-board",
		title: "Своя игра",
		tagline: "Оригинальная «Своя игра»: табло тем, кнопка, кот в мешке и финал.",
		description:
			"Оригинальная «Своя игра» (SIGame): те же правила и тот же стол, что в SIGame Online. Ведущий выбирает пак в библиотеке паков — готовые русские паки сообщества скачиваются в один клик — загружает свой файл .siq или собирает пак прямо в лобби. Картинки, звук и видео из пака видят все за столом.\n\nЗа столом до 12 игроков, остальные смотрят. Ведущий — человек, игроки по умолчанию отвечают голосом, как на эфире; тип игры можно сменить на упрощённую, квиз или игру по очереди. Вопросы со ставкой, кот в мешке, вопросы без риска и финальный раунд работают как в оригинале.\n\nИгроки заходят по одной ссылке и входят через Twitch. Игра идёт на компьютере ведущего, паки остаются у него. Очки виртуальные: без ставок на деньги и призов.",
		status: "available",
		// Inside the free Showbase Host.
		free: true,
		category: "Викторина",
		version: "0.4.0",
		cover: "/art/quiz.webp",
		developer: "Paracetamol",
		players: "До 12 игроков и зрители",
	},
]);

// Older directory rows can retain a retired module or its original working title.
export function storefrontGames(rows: Listing[]) {
	return rows.filter(row => row.id !== diagnosticModule.id).map(row =>
		row.id === "wheel-show" && row.title === "Wheel Show" ? { ...row, title: "Поле чудес" } : row);
}
