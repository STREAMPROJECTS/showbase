// Packs for the «Своя кнопка» tests: SIQ archives in the v4 and v5 formats and a pack object
// with every question type for the rules.
import type { Pack, PackQuestion } from "../../games/quiz/model.js";
import { zip } from "./quiz-zip.js";

export const png = Buffer.from(
	"89504e470d0a1a0a0000000d4948445200000001000000010806000000" +
		"1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082",
	"hex",
);
export const mp3 = Buffer.concat([
	Buffer.from("494433030000000000", "hex"),
	Buffer.alloc(2048, 7),
]);
export const mp4 = Buffer.concat([
	Buffer.from("000000186674797069736f6d", "hex"),
	Buffer.alloc(70 * 1024, 3),
]);

export const v4Xml = `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE package [<!ENTITY boom "boom">]>
<package name="Пак четвёртой версии" version="4" date="01.02.2020" publisher="Тестовое издательство" xmlns="http://vladimirkhil.com/ygpackage3.0.xsd">
	<info><authors><author>Автор Один</author><author>Автор Два</author></authors></info>
	<rounds>
		<round name="Первый раунд">
			<themes>
				<theme name="Разное &amp; всякое">
					<info><comments>Комментарий темы</comments></info>
					<questions>
						<question price="100">
							<scenario><atom>Простой вопрос про &lt;скобки&gt; и &#1105;лку</atom></scenario>
							<right><answer>Ёлка</answer><answer>Ель</answer></right>
						</question>
						<question price="200">
							<type name="auction" />
							<scenario><atom><![CDATA[Вопрос со ставкой & <тегами>]]></atom></scenario>
							<right><answer>Ставка</answer></right>
						</question>
						<question price="300">
							<type name="cat"><param name="theme">Кошачья тема</param><param name="cost">0</param></type>
							<scenario><atom>Кот в мешке</atom></scenario>
							<right><answer>Мяу</answer></right>
						</question>
						<question price="400">
							<type name="bagcat"><param name="theme">Мешок</param><param name="cost">[100;500]/200</param><param name="self">true</param><param name="knows">before</param></type>
							<scenario><atom>Мешок с ценой</atom></scenario>
							<right><answer>Мешок</answer></right>
						</question>
						<question price="500">
							<type name="bagcat"><param name="cost">700</param><param name="knows">never</param></type>
							<scenario><atom>Подарок</atom></scenario>
							<right><answer>Подарок</answer></right>
						</question>
					</questions>
				</theme>
				<theme name="Медиа">
					<questions>
						<question price="100">
							<type name="sponsored" />
							<scenario>
								<atom>Кто на картинке?</atom>
								<atom type="image">@кот рыжий.png</atom>
								<atom type="marker" />
								<atom type="voice" time="5">@мяу.mp3</atom>
							</scenario>
							<right><answer>Кот</answer></right>
							<wrong><answer>Собака</answer></wrong>
							<info><comments>Рыжий кот</comments></info>
						</question>
						<question price="200" />
						<question price="300">
							<scenario><atom type="image">@нет такого.png</atom></scenario>
							<right><answer>Пусто</answer></right>
						</question>
						<question price="400">
							<scenario><atom type="image">https://example.com/remote.png</atom></scenario>
							<right><answer>Ссылка</answer></right>
						</question>
						<question price="500">
							<scenario><atom type="image">@vector.svg</atom></scenario>
							<right><answer>Вектор</answer></right>
						</question>
					</questions>
				</theme>
			</themes>
		</round>
		<round name="Финал" type="final">
			<themes>
				<theme name="Финальная тема"><questions><question price="0"><scenario><atom>Финальный вопрос</atom></scenario><right><answer>Финал</answer></right></question></questions></theme>
				<theme name="Вторая тема"><questions><question price="0"><scenario><atom>Ещё вопрос</atom></scenario><right><answer>Ещё</answer></right></question></questions></theme>
			</themes>
		</round>
	</rounds>
</package>`;

/** A v4 pack as SIGame writes it: media under Images/ and Audio/, names escaped as %XX. */
export function v4Pack() {
	return zip([
		{ name: "content.xml", data: v4Xml },
		{
			name: `Images/${encodeURIComponent("кот рыжий.png")}`,
			data: png,
			flags: 0,
		},
		{ name: "Audio/мяу.mp3", data: mp3, store: true },
		{ name: "Images/vector.svg", data: "<svg/>" },
		{ name: "Texts/authors.xml", data: "<authors/>" },
	]);
}

export const v5Xml = `<?xml version="1.0" encoding="utf-8"?>
<package name="Пак пятой версии" version="5" date="2024-05-01" xmlns="https://github.com/VladimirKhil/SI/blob/master/assets/siq_5.xsd">
	<info><authors><author>Автор Пятый</author></authors></info>
	<rounds>
		<round name="Раунд">
			<themes>
				<theme name="Медиа">
					<questions>
						<question price="100">
							<params>
								<param name="question" type="content">
									<item>Текст вопроса</item>
									<item type="image" isRef="True" placement="screen">картинка.png</item>
									<item type="audio" isRef="True" duration="00:00:05">звук.mp3</item>
									<item type="video" isRef="True">clip.mp4</item>
								</param>
								<param name="answer" type="content"><item type="image" isRef="True">ответ.png</item></param>
							</params>
							<right><answer>Ответ</answer></right>
						</question>
						<question price="200" type="secret">
							<params>
								<param name="selectionMode">any</param>
								<param name="theme">Секретная тема</param>
								<param name="price" type="numberSet"><numberSet minimum="100" maximum="500" step="200" /></param>
								<param name="question" type="content"><item>Вопрос кота</item></param>
							</params>
							<right><answer>Кот</answer></right>
						</question>
						<question price="300" type="stake">
							<params><param name="question" type="content"><item>Аукцион</item></param></params>
							<right><answer>Да</answer></right>
						</question>
						<question price="400" type="forAll">
							<params><param name="question" type="content"><item>Для всех</item></param></params>
							<right><answer>Все</answer></right>
						</question>
						<question price="500" type="noRisk">
							<params><param name="question" type="content"><item>Без риска</item></param></params>
							<right><answer>Риск</answer></right>
						</question>
						<question price="600" type="secretNoQuestion">
							<params><param name="price" type="numberSet"><numberSet minimum="600" maximum="600" /></param></params>
							<right><answer>Подарок</answer></right>
						</question>
						<question price="700" type="brandNewType">
							<params><param name="question" type="content"><item>Новый тип</item></param></params>
							<right><answer>Новый</answer></right>
						</question>
						<question price="800">
							<params />
							<right><answer>Пусто</answer></right>
						</question>
						<question price="-1">
							<params><param name="question" type="content"><item>Минус</item></param></params>
						</question>
					</questions>
				</theme>
			</themes>
		</round>
	</rounds>
</package>`;

export function v5Pack(extra: { video?: Buffer } = {}) {
	return zip([
		{ name: "content.xml", data: v5Xml },
		{ name: "Images/картинка.png", data: png },
		{ name: "Images/ответ.png", data: Buffer.concat([png, Buffer.from([1])]) },
		{ name: "Audio/звук.mp3", data: mp3 },
		{ name: "Video/clip.mp4", data: extra.video ?? mp4, store: true },
	]);
}

export const media = {
	image: "a".repeat(64),
	audio: "b".repeat(64),
	bigAudio: "c".repeat(64),
	video: "d".repeat(64),
};

const q = (
	price: number,
	text: string,
	right: string[],
	extra: Partial<PackQuestion> = {},
): PackQuestion => ({
	price,
	type: "simple",
	content: [{ kind: "text", text }],
	answer: [],
	right,
	wrong: [],
	...extra,
});

/** Every question type on one board, a round to fill and a final with three themes. */
export const rulesPack: Pack = {
	id: "rules",
	name: "Правила",
	authors: ["Тест"],
	media: {
		[media.image]: { kind: "image", mime: "image/png", bytes: 1000 },
		[media.audio]: { kind: "audio", mime: "audio/mpeg", bytes: 2000 },
		[media.bigAudio]: {
			kind: "audio",
			mime: "audio/mpeg",
			bytes: 6 * 1024 * 1024,
		},
		[media.video]: { kind: "video", mime: "video/mp4", bytes: 3000 },
	},
	rounds: [
		{
			name: "Первый",
			final: false,
			themes: [
				{
					name: "Обычные",
					questions: [
						q(100, "Столица Франции?", ["Париж"]),
						q(200, "Сколько будет дважды два?", ["Четыре", "4"]),
						q(300, "Самая большая планета?", ["Юпитер"], { type: "stake" }),
						q(400, "Кто написал «Муму»?", ["Тургенев"], {
							type: "secret",
							theme: "Литература",
							priceSet: { min: 100, max: 500, step: 200 },
							selection: "exceptCurrent",
						}),
						q(500, "Подарок", ["Подарок"], {
							type: "secretNoQuestion",
							priceSet: { min: 700, max: 700, step: 0 },
							selection: "any",
						}),
					],
				},
				{
					name: "Особые",
					questions: [
						q(100, "Какого цвета небо?", ["Голубое", "Синее"], {
							type: "noRisk",
						}),
						q(200, "Как зовут ёжика в тумане?", ["Ёжик"], { type: "forAll" }),
						q(300, "Сколько ног у паука?", ["Восемь", "8"], {
							type: "stakeAll",
						}),
						q(400, "Что на картинке?", ["Кот"], {
							content: [
								{ kind: "text", text: "Что на картинке?" },
								{ kind: "image", media: media.image },
								{ kind: "audio", media: media.audio },
								{ kind: "audio", media: media.bigAudio },
								{ kind: "video", media: media.video },
							],
							answer: [{ kind: "image", media: media.image }],
						}),
						{ ...q(500, "Пустая", ["—"]), price: -1 },
					],
				},
			],
		},
		{
			name: "Финал",
			final: true,
			themes: [
				{
					name: "Животные",
					questions: [q(0, "Самое быстрое животное?", ["Гепард"])],
				},
				{
					name: "Космос",
					questions: [q(0, "Ближайшая к Солнцу планета?", ["Меркурий"])],
				},
				{
					name: "Книги",
					questions: [q(0, "Автор «Евгения Онегина»?", ["Пушкин"])],
				},
			],
		},
	],
};
