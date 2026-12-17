// The settings of «Своя игра», laid out as the «Правила» and «Время» tabs of the original SIGame
// «Новая игра» dialog, with its wording. Keys are the properties of the engine's RulesSettings and
// TimeSettings (games/sigame/engine, SI.Contracts); the room keeps only checked values.
// Served to the organizer's page as /quiz/rules.js and imported by the room (packaged as public/rules.js): no Node or DOM here.

export type GameMode = "Classic" | "Sequential" | "Quiz" | "TurnTaking";
export const gameModes: readonly GameMode[] = ["Classic", "Sequential", "Quiz", "TurnTaking"];

/** «Тип игры» with the hints the original shows under the list and one plain line for the first screen. */
export const gameTypes: { id: GameMode; name: string; short: string; hints: string[] }[] = [
	{
		id: "Classic",
		name: "Классическая",
		short: "Как в телеигре: игроки выбирают вопросы на табло и жмут кнопку, в конце финал со ставками.",
		hints: [
			"Перед началом игры показываются темы раундов",
			"Таблица: вопросы выбираются игроками. Основной тип вопроса: с кнопкой",
			"Список тем: удаляются темы и играется последняя. Основной тип вопроса: для всех со ставкой",
		],
	},
	{
		id: "Sequential",
		name: "Упрощённая",
		short: "Вопросы табло идут по порядку, выбирать не нужно.",
		hints: [
			"Таблица: вопросы играются по очереди. Основной тип вопроса: с кнопкой",
			"Список тем: удаляются темы и играется последняя. Основной тип вопроса: для всех со ставкой",
		],
	},
	{
		id: "Quiz",
		name: "Квиз",
		short: "На каждый вопрос отвечают все игроки.",
		hints: ["Таблица: вопросы играются по очереди. Основной тип вопроса: для всех", "Список тем: вопросы играются по очереди. Основной тип вопроса: для всех"],
	},
	{
		id: "TurnTaking",
		name: "Игра по очереди",
		short: "Игроки ходят по очереди и отвечают на свой вопрос.",
		hints: [
			"Таблица: вопросы выбираются игроками. Основной тип вопроса: для себя. После каждого вопроса ход переходит к следующему игроку",
			"Список тем: удаляются темы и играется последняя. Основной тип вопроса: для всех со ставкой",
		],
	},
];

export interface Rules {
	GameMode: GameMode;
	Oral: boolean;
	OralPlayersActions: boolean;
	Managed: boolean;
	PlayAllThemesInThemesRemovalRound: boolean;
	FalseStart: boolean;
	PartialText: boolean;
	PartialImages: boolean;
	QuestionWithButtonPenalty: "None" | "SubtractPoints";
	ButtonPressMode: "RandomWithinInterval" | "FirstWins" | "FirstWinsClient";
	QuestionForYourselfPenalty: "None" | "SubtractPoints";
	QuestionForYourselfFactor: number;
	QuestionForAllPenalty: "None" | "SubtractPoints";
	ValidateEqualAnswersSeparately: boolean;
	AllowEveryoneToPlayHiddenStakes: boolean;
	ReadingSpeed: number;
	UseAppellations: boolean;
	DisplayAnswerOptionsOneByOne: boolean;
	DisplayAnswerOptionsLabels: boolean;
}

/** The engine's defaults (RulesSettings.Default), except «Устная игра»: on Showbase the showman is the organizer,
 * a person on stream, and players answer by voice (owner, 2026-12-17). */
export const defaultRules: Rules = {
	GameMode: "Classic",
	Oral: true,
	OralPlayersActions: true,
	Managed: false,
	PlayAllThemesInThemesRemovalRound: false,
	FalseStart: true,
	PartialText: false,
	PartialImages: false,
	QuestionWithButtonPenalty: "SubtractPoints",
	ButtonPressMode: "RandomWithinInterval",
	QuestionForYourselfPenalty: "None",
	QuestionForYourselfFactor: 2,
	QuestionForAllPenalty: "SubtractPoints",
	ValidateEqualAnswersSeparately: false,
	AllowEveryoneToPlayHiddenStakes: true,
	ReadingSpeed: 20,
	UseAppellations: true,
	DisplayAnswerOptionsOneByOne: true,
	DisplayAnswerOptionsLabels: true,
};

type Key = keyof Rules;
export type RuleItem =
	| { kind: "flag"; key: Key; label: string; hint?: string; needs?: Key; blockedBy?: Key }
	| { kind: "choice"; key: Key; label: string; options: [string, string][] }
	| { kind: "count"; key: Key; label: string; min: number; max: number; unit?: string };

const penalty: [string, string][] = [
	["None", "Нет штрафа (без риска)"],
	["SubtractPoints", "Снимать очки"],
];

/** The «Правила» tab after «Тип игры», group by group. */
export const ruleGroups: { title?: string; items: RuleItem[] }[] = [
	{
		items: [
			{ kind: "flag", key: "Oral", label: "Устная игра", hint: "Если ведущий – человек. Хорошо подходит для стримов. Игроки делают выбор и дают ответ голосом" },
			{ kind: "flag", key: "OralPlayersActions", label: "Разрешать игрокам делать выбор в устной игре", needs: "Oral" },
			{ kind: "flag", key: "Managed", label: "Управляемая игра", hint: "Игра продолжается только по нажатию кнопки \"Дальше\"" },
		],
	},
	{ title: "Раунд: Финал", items: [{ kind: "flag", key: "PlayAllThemesInThemesRemovalRound", label: "Играть все вопросы" }] },
	{
		title: "Вопрос: С кнопкой",
		items: [
			{ kind: "flag", key: "FalseStart", label: "Фальстарты", hint: "нельзя нажимать на кнопку до окончания чтения вопроса" },
			{ kind: "flag", key: "PartialText", label: "Частичный вывод текста", hint: "При игре без фальстартов текст выводится порционно", blockedBy: "FalseStart" },
			{ kind: "flag", key: "PartialImages", label: "Частичный вывод изображений", hint: "При игре без фальстартов изображения выводятся порционно", blockedBy: "FalseStart" },
			{ kind: "choice", key: "QuestionWithButtonPenalty", label: "Штраф за неверный ответ", options: penalty },
			{
				kind: "choice",
				key: "ButtonPressMode",
				label: "Режим нажатия кнопки",
				options: [
					["RandomWithinInterval", "Рандом из ранних нажавших"],
					["FirstWins", "Кто первым нажал (по версии сервера)"],
					["FirstWinsClient", "Кто первым нажал (по версии клиента)"],
				],
			},
		],
	},
	{
		title: "Вопрос: Для себя",
		items: [
			{ kind: "choice", key: "QuestionForYourselfPenalty", label: "Штраф за неверный ответ", options: penalty },
			{ kind: "count", key: "QuestionForYourselfFactor", label: "Мультипликатор стоимости", min: 1, max: 10 },
		],
	},
	{
		title: "Вопрос: Для всех",
		items: [
			{ kind: "choice", key: "QuestionForAllPenalty", label: "Штраф за неверный ответ", options: penalty },
			{
				kind: "flag",
				key: "ValidateEqualAnswersSeparately",
				label: "Оценивать одинаковые ответы по отдельности",
				hint: "Одинаковые ответы разных игроков можно оценить по-разному, например, в зависимости от времени ответа",
			},
		],
	},
	{
		title: "Вопрос: Для всех со ставкой",
		items: [{ kind: "flag", key: "AllowEveryoneToPlayHiddenStakes", label: "Играют все игроки", hint: "даже с 0 или отрицательным счётом" }],
	},
	{
		title: "Другое",
		items: [
			{ kind: "count", key: "ReadingSpeed", label: "Скорость чтения вопроса", min: 1, max: 100, unit: "символов в секунду" },
			{ kind: "flag", key: "UseAppellations", label: "Апелляции ответов", hint: "Кнопки \"Я прав\" и \"Я против\"" },
			{ kind: "flag", key: "DisplayAnswerOptionsOneByOne", label: "Показывать варианты ответа по очереди" },
			{ kind: "flag", key: "DisplayAnswerOptionsLabels", label: "Показывать буквы вариантов ответа" },
		],
	},
];

export interface Times {
	QuestionSelection: number;
	ThemeSelection: number;
	PlayerSelection: number;
	ButtonPressing: number;
	ButtonsAccepting: number;
	Answering: number;
	SoloAnswering: number;
	HiddenAnswering: number;
	StakeMaking: number;
	ShowmanDecision: number;
	Round: number;
	ButtonBlocking: number;
	Reflection: number;
	Image: number;
	PartialImage: number;
}

/** The engine's defaults (TimeSettings.Default): seconds, ButtonsAccepting in milliseconds. */
export const defaultTimes: Times = {
	QuestionSelection: 30,
	ThemeSelection: 30,
	PlayerSelection: 30,
	ButtonPressing: 5,
	ButtonsAccepting: 300,
	Answering: 25,
	SoloAnswering: 25,
	HiddenAnswering: 45,
	StakeMaking: 30,
	ShowmanDecision: 30,
	Round: 3600,
	ButtonBlocking: 3,
	Reflection: 2,
	Image: 5,
	PartialImage: 3,
};

/** The «Время» tab in the original order. */
export const timeItems: { key: keyof Times; label: string; min: number; max: number; unit: string }[] = [
	{ key: "QuestionSelection", label: "Выбор вопроса", min: 1, max: 120, unit: "с" },
	{ key: "ThemeSelection", label: "Выбор темы (удаление)", min: 1, max: 120, unit: "с" },
	{ key: "PlayerSelection", label: "Выбор другого игрока (передача вопроса)", min: 1, max: 120, unit: "с" },
	{ key: "ButtonPressing", label: "Нажатие кнопки (уменьшение рамки для ответа)", min: 1, max: 120, unit: "с" },
	{ key: "ButtonsAccepting", label: "Интервал нажатий кнопок (нажавший первым будет определён случайным образом)", min: 0, max: 1000, unit: "мс" },
	{ key: "Answering", label: "Ответ после нажатия на кнопку", min: 1, max: 120, unit: "с" },
	{ key: "SoloAnswering", label: "Ответ на спецвопрос", min: 1, max: 120, unit: "с" },
	{ key: "HiddenAnswering", label: "Ответ на вопрос для всех", min: 1, max: 120, unit: "с" },
	{ key: "StakeMaking", label: "Ставка", min: 1, max: 120, unit: "с" },
	{ key: "ShowmanDecision", label: "Решения ведущего", min: 1, max: 300, unit: "с" },
	{ key: "Round", label: "Раунд", min: 1, max: 10800, unit: "с" },
	{ key: "ButtonBlocking", label: "Блокировка кнопки при фальстарте", min: 1, max: 10, unit: "с" },
	{ key: "Reflection", label: "Вывод правильного ответа", min: 1, max: 10, unit: "с" },
	{ key: "Image", label: "Вывод изображения", min: 1, max: 10, unit: "с" },
	{ key: "PartialImage", label: "Вывод частичных изображений", min: 1, max: 20, unit: "с" },
];

const record = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const whole = (v: unknown, min: number, max: number) => (Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max ? (v as number) : undefined);

/** `base` with every valid field of `input`; anything else is ignored. */
export function cleanRules(input: unknown, base: Rules = defaultRules): Rules {
	const v = record(input);
	const next: Rules = { ...defaultRules, ...base };
	if (gameModes.includes(v.GameMode as GameMode)) next.GameMode = v.GameMode as GameMode;
	for (const group of ruleGroups)
		for (const item of group.items) {
			const value = v[item.key];
			if (value === undefined) continue;
			if (item.kind === "flag" && typeof value === "boolean") (next[item.key] as boolean) = value;
			if (item.kind === "choice" && item.options.some(([id]) => id === value)) (next[item.key] as string) = value as string;
			if (item.kind === "count") {
				const n = whole(value, item.min, item.max);
				if (n !== undefined) (next[item.key] as number) = n;
			}
		}
	return next;
}

export function cleanTimes(input: unknown, base: Times = defaultTimes): Times {
	const v = record(input);
	const next: Times = { ...defaultTimes, ...base };
	for (const item of timeItems) {
		const n = whole(v[item.key], item.min, item.max);
		if (n !== undefined) next[item.key] = n;
	}
	return next;
}
