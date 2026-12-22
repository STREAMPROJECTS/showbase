// What both sides of a live evening know: the games in their order, the pack and the words. A guest answers like a
// person who knows the game: by the hint, never by anything the page keeps to itself.
import { zip } from "../../dist/tests/fixtures/quiz-zip.js";
import { png } from "../../dist/tests/fixtures/quiz-packs.js";
import { tone } from "../stand.mjs";

export const site = "https://showbase-swart.vercel.app";
export const relay = "wss://showbase-relay.showbase-streamprojects.workers.dev";
export const order = ["wheel-show", "lotomal", "quiz-board"];
export const words = [
	{ word: "Самовар", hint: "В нём кипятят воду для чая" },
	{ word: "Карусель", hint: "Лошадки бегут по кругу и никого не догоняют" },
	{ word: "Молоко", hint: "Его пьют с печеньем" },
];

const themes = [["Столицы", ["Франция", "Италия", "Япония"]], ["Числа", ["Дважды два", "Дюжина", "Сотня без одного"]]];
const question = (text, price) => {
	const extra = { 100: '<item type="image" isRef="True" placement="screen">флаг.png</item>', 200: '<item type="audio" isRef="True" placement="background">гимн.wav</item>' }[price] ?? "";
	return `<question price="${price}"><params><param name="question" type="content"><item>${text}?</item>${extra}</param></params><right><answer>Ответ</answer></right></question>`;
};
const theme = ([name, list]) => `<theme name="${name}"><questions>${list.map((text, n) => question(text, (n + 1) * 100)).join("")}</questions></theme>`;
export const pack = zip([
	{ name: "content.xml", data: `<?xml version="1.0" encoding="utf-8"?><package name="Живая комната" version="5" xmlns="https://github.com/VladimirKhil/SI/blob/master/assets/siq_5.xsd"><info><authors><author>Showbase</author></authors></info><rounds><round name="Первый"><themes>${themes.map(theme).join("")}</themes></round></rounds></package>` },
	{ name: "Images/флаг.png", data: png },
	{ name: "Audio/гимн.wav", data: tone(1.3) },
]);
/** The log of a guest is public: no lobby codes, no addresses. */
export const quiet = (text) => String(text).replace(/\s+/g, " ").replace(/https?:\/\/\S+/g, "<link>").replace(/\b[0-9A-F]{4} ?[0-9A-F]{4}\b/g, "<code>");
