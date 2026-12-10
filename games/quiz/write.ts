// Writes a pack in the open SIQ format, version 5 (content.xml): the built-in pack and the packs an
// organizer makes in the lobby. The original SIGame engine reads it like any downloaded pack.
import type { QuestionType } from "./model.js";

export interface DraftQuestion {
	price: number;
	text: string;
	/** Right answers; the first one is shown to everybody. */
	right: string[];
	type?: QuestionType | undefined;
	/** A secret question's own theme and price. */
	theme?: string | undefined;
	cost?: number | undefined;
	comment?: string | undefined;
}
export interface DraftTheme {
	name: string;
	questions: DraftQuestion[];
}
export interface DraftRound {
	name: string;
	final?: boolean | undefined;
	themes: DraftTheme[];
}
export interface Draft {
	name: string;
	authors: string[];
	rounds: DraftRound[];
}

export const draftLimits = {
	rounds: 10,
	themes: 12,
	questions: 10,
	text: 2000,
	name: 200,
	answers: 10,
} as const;

const types = new Set<QuestionType>([
	"simple",
	"stake",
	"stakeAll",
	"secret",
	"secretPublicPrice",
	"secretNoQuestion",
	"noRisk",
	"forAll",
]);

/** Characters XML 1.0 cannot carry are dropped. */
const xmlSafe = (text: string) =>
	Array.from(text)
		.filter((ch) => {
			const code = ch.codePointAt(0) ?? 0;
			return (code >= 32 && code !== 0xfffe && code !== 0xffff) || code === 9 || code === 10 || code === 13;
		})
		.join("");

const xml = (text: string) =>
	xmlSafe(text)
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");

const clip = (value: unknown, max: number) =>
	typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";

export class DraftError extends Error {}

/** Checks a draft from a page and returns a clean copy; refuses anything it cannot write. */
export function cleanDraft(input: unknown): Draft {
	const record = (x: unknown): x is Record<string, unknown> =>
		typeof x === "object" && x !== null && !Array.isArray(x);
	if (!record(input) || !Array.isArray(input.rounds)) throw new DraftError("Пак не заполнен");
	const name = clip(input.name, draftLimits.name);
	if (!name) throw new DraftError("Назовите пак");
	const authors = (Array.isArray(input.authors) ? input.authors : [])
		.map((a) => clip(a, 100))
		.filter(Boolean)
		.slice(0, 5);
	if (input.rounds.length > draftLimits.rounds) throw new DraftError("Не больше 10 раундов");
	const rounds: DraftRound[] = [];
	for (const [r, round] of input.rounds.entries()) {
		if (!record(round) || !Array.isArray(round.themes)) throw new DraftError("Раунд не заполнен");
		if (round.themes.length > draftLimits.themes) throw new DraftError("Не больше 12 тем в раунде");
		const final = round.final === true;
		const themes: DraftTheme[] = [];
		for (const theme of round.themes) {
			if (!record(theme) || !Array.isArray(theme.questions)) throw new DraftError("Тема не заполнена");
			if (theme.questions.length > draftLimits.questions) throw new DraftError("Не больше 10 вопросов в теме");
			const questions: DraftQuestion[] = [];
			for (const q of theme.questions) {
				if (!record(q)) continue;
				const text = typeof q.text === "string" ? q.text.trim().slice(0, draftLimits.text) : "";
				const right = (Array.isArray(q.right) ? q.right : [q.right])
					.map((a) => clip(a, 300))
					.filter(Boolean)
					.slice(0, draftLimits.answers);
				if (!text && !right.length) continue;
				if (!text) throw new DraftError("У вопроса нет текста");
				if (!right.length) throw new DraftError(`Нет ответа на вопрос «${text.slice(0, 40)}»`);
				const price = Number.isSafeInteger(q.price) ? Math.max(0, Math.min(1_000_000, q.price as number)) : 0;
				const type = typeof q.type === "string" && types.has(q.type as QuestionType) ? (q.type as QuestionType) : "simple";
				const cost = Number.isSafeInteger(q.cost) ? Math.max(0, Math.min(1_000_000, q.cost as number)) : undefined;
				questions.push({
					price: final ? 0 : price,
					text,
					right,
					type: final ? "simple" : type,
					theme: clip(q.theme, 200) || undefined,
					cost,
					comment: clip(q.comment, 500) || undefined,
				});
			}
			const themeName = clip(theme.name, draftLimits.name);
			if (!questions.length) continue;
			if (!themeName) throw new DraftError("Назовите каждую тему");
			themes.push({ name: themeName, questions });
		}
		if (!themes.length) continue;
		rounds.push({ name: clip(round.name, draftLimits.name) || `Раунд ${r + 1}`, final, themes });
	}
	if (!rounds.length) throw new DraftError("Добавьте хотя бы один вопрос");
	return { name, authors, rounds };
}

function question(q: DraftQuestion) {
	const type = q.type && q.type !== "simple" ? ` type="${q.type}"` : "";
	const params: string[] = [];
	if (q.type === "secret" || q.type === "secretPublicPrice" || q.type === "secretNoQuestion") {
		if (q.theme) params.push(`<param name="theme">${xml(q.theme)}</param>`);
		const cost = q.cost ?? q.price;
		params.push(`<param name="price" type="numberSet"><numberSet minimum="${cost}" maximum="${cost}" /></param>`);
	}
	if (q.type !== "secretNoQuestion")
		params.push(`<param name="question" type="content"><item>${xml(q.text)}</item></param>`);
	const right = q.right.map((a) => `<answer>${xml(a)}</answer>`).join("");
	const info = q.comment ? `<info><comments>${xml(q.comment)}</comments></info>` : "";
	return `<question price="${q.price}"${type}>${info}<params>${params.join("")}</params><right>${right}</right></question>`;
}

/** content.xml of a pack in format 5. */
export function contentXml(draft: Draft, date = new Date()): string {
	const day = date.toISOString().slice(0, 10);
	const authors = draft.authors.map((a) => `<author>${xml(a)}</author>`).join("");
	const rounds = draft.rounds
		.map((round) => {
			const themes = round.themes
				.map((theme) => `<theme name="${xml(theme.name)}"><questions>${theme.questions.map(question).join("")}</questions></theme>`)
				.join("");
			return `<round name="${xml(round.name)}"${round.final ? ' type="final"' : ""}><themes>${themes}</themes></round>`;
		})
		.join("");
	return `<?xml version="1.0" encoding="utf-8"?>\n<package name="${xml(draft.name)}" version="5" date="${day}" xmlns="https://github.com/VladimirKhil/SI/blob/master/assets/siq_5.xsd"><info><authors>${authors}</authors></info><rounds>${rounds}</rounds></package>\n`;
}
