// «Своя кнопка»: reading SIQ packs (v4, v5), hostile archives, answer matching and the public file list.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { quizFiles, quizPages, quizSession } from "../games/quiz/files.js";
import { matches, normalize } from "../games/quiz/match.js";
import type { Pack, PackItem } from "../games/quiz/model.js";
import { importPack, PackError, parseContent } from "../games/quiz/siq.js";
import { parseXml, XmlError } from "../games/quiz/xml.js";
import { mp3, png, v4Pack, v4Xml, v5Pack } from "./fixtures/quiz-packs.js";
import { zip } from "./fixtures/quiz-zip.js";

const dirs: string[] = [];
afterEach(async () => {
	for (const dir of dirs.splice(0))
		await rm(dir, { recursive: true, force: true });
});
async function temp() {
	const dir = await mkdtemp(join(tmpdir(), "showbase-quiz-"));
	dirs.push(dir);
	return dir;
}
async function packFile(bytes: Buffer) {
	const dir = await temp();
	const file = join(dir, "pack.siq");
	await writeFile(file, bytes);
	return { dir, file, media: join(dir, "media") };
}
const texts = (items: readonly PackItem[]) =>
	items.flatMap((i) => (i.kind === "text" ? [i.text] : []));
const kinds = (items: readonly PackItem[]) => items.map((i) => i.kind);
const question = (pack: Pack, round: number, theme: number, index: number) => {
	const q = pack.rounds[round]?.themes[theme]?.questions[index];
	if (!q) throw new Error(`no question ${round}/${theme}/${index}`);
	return q;
};

test("a v4 pack: types, costs, entities, markers and %-escaped media names", async () => {
	const { file, media } = await packFile(v4Pack());
	const pack = await importPack(file, media);
	expect(pack.name).toBe("Пак четвёртой версии");
	expect(pack.authors).toEqual(["Автор Один", "Автор Два"]);
	expect(pack.publisher).toBe("Тестовое издательство");
	expect(pack.id).toMatch(/^[0-9a-f]{64}$/);
	expect(pack.rounds.map((r) => [r.name, r.final])).toEqual([
		["Первый раунд", false],
		["Финал", true],
	]);
	const first = pack.rounds[0]?.themes[0];
	expect(first?.name).toBe("Разное & всякое");
	expect(first?.comment).toBe("Комментарий темы");

	const simple = question(pack, 0, 0, 0);
	expect(simple.type).toBe("simple");
	expect(texts(simple.content)).toEqual(["Простой вопрос про <скобки> и ёлку"]);
	expect(simple.right).toEqual(["Ёлка", "Ель"]);
	expect(texts(question(pack, 0, 0, 1).content)).toEqual([
		"Вопрос со ставкой & <тегами>",
	]);
	expect(question(pack, 0, 0, 1).type).toBe("stake");

	const cat = question(pack, 0, 0, 2);
	expect(cat).toMatchObject({
		type: "secret",
		theme: "Кошачья тема",
		selection: "exceptCurrent",
		// cost 0: the smallest or the largest price of the round
		priceSet: { min: 100, max: 500 },
	});
	const bag = question(pack, 0, 0, 3);
	expect(bag).toMatchObject({
		type: "secretPublicPrice",
		selection: "any",
		priceSet: { min: 100, max: 500, step: 200 },
	});
	const gift = question(pack, 0, 0, 4);
	expect(gift).toMatchObject({
		type: "secretNoQuestion",
		priceSet: { min: 700, max: 700 },
	});

	const sponsored = question(pack, 0, 1, 0);
	expect(sponsored.type).toBe("noRisk");
	expect(kinds(sponsored.content)).toEqual(["text", "image"]);
	expect(kinds(sponsored.answer)).toEqual(["audio"]);
	expect(sponsored.wrong).toEqual(["Собака"]);
	expect(sponsored.comment).toBe("Рыжий кот");
	const image = sponsored.content[1];
	const audio = sponsored.answer[0];
	if (image?.kind !== "image" || audio?.kind !== "audio")
		throw new Error("media");
	expect(audio.duration).toBe(5000);
	expect(pack.media[image.media]).toEqual({
		kind: "image",
		mime: "image/png",
		bytes: png.length,
	});
	expect(pack.media[audio.media]?.mime).toBe("audio/mpeg");
	expect(readFileSync(join(media, image.media))).toEqual(png);
	expect(readFileSync(join(media, audio.media))).toEqual(mp3);

	// An empty cell, a missing file, an outside link and an SVG never become media.
	expect(question(pack, 0, 1, 1).content).toEqual([]);
	expect(texts(question(pack, 0, 1, 2).content)[0]).toContain("нет файла");
	expect(texts(question(pack, 0, 1, 3).content)[0]).toContain("внешней ссылке");
	expect(texts(question(pack, 0, 1, 4).content)[0]).toContain(
		"не показывается",
	);
	expect(Object.keys(pack.media)).toHaveLength(2);
	// Only content-addressed files remain: no temporary parts.
	expect(readdirSync(media).sort()).toEqual(Object.keys(pack.media).sort());
	expect(question(pack, 1, 0, 0).price).toBe(0);
});

test("a v5 pack: params, numberSet, selection mode, placement, durations and unknown types", async () => {
	const { file, media } = await packFile(v5Pack());
	const pack = await importPack(file, media);
	expect(pack.name).toBe("Пак пятой версии");
	const first = question(pack, 0, 0, 0);
	expect(kinds(first.content)).toEqual(["text", "image", "audio", "video"]);
	expect(first.content[1]).toMatchObject({ placement: "screen" });
	expect(first.content[2]).toMatchObject({ duration: 5000 });
	expect(kinds(first.answer)).toEqual(["image"]);
	expect(
		Object.values(pack.media)
			.map((m) => m.mime)
			.sort(),
	).toEqual(["audio/mpeg", "image/png", "image/png", "video/mp4"]);
	expect(question(pack, 0, 0, 1)).toMatchObject({
		type: "secret",
		theme: "Секретная тема",
		selection: "any",
		priceSet: { min: 100, max: 500, step: 200 },
	});
	expect(question(pack, 0, 0, 2).type).toBe("stake");
	expect(question(pack, 0, 0, 3).type).toBe("forAll");
	expect(question(pack, 0, 0, 4).type).toBe("noRisk");
	expect(question(pack, 0, 0, 5)).toMatchObject({
		type: "secretNoQuestion",
		priceSet: { min: 600, max: 600 },
	});
	expect(question(pack, 0, 0, 6).type).toBe("simple");
	expect(question(pack, 0, 0, 7).content).toEqual([]);
	expect(question(pack, 0, 0, 8).price).toBe(-1);
});

test("the same media in two packs is stored once", async () => {
	const dir = await temp();
	const media = join(dir, "media");
	const a = join(dir, "a.siq");
	const b = join(dir, "b.siq");
	await writeFile(a, v5Pack());
	await writeFile(b, v5Pack({ video: Buffer.alloc(1000, 9) }));
	const first = await importPack(a, media);
	const second = await importPack(b, media);
	expect(first.id).not.toBe(second.id);
	const shared = Object.keys(first.media).filter((k) => k in second.media);
	expect(shared).toHaveLength(3);
	expect(readdirSync(media)).toHaveLength(5);
});

test("broken and hostile packs are refused with a clear reason", async () => {
	const refuse = async (bytes: Buffer, reason: RegExp) => {
		const { file, media } = await packFile(bytes);
		const error = await importPack(file, media).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(PackError);
		expect((error as Error).message).toMatch(reason);
		if (existsSync(media))
			expect(readdirSync(media).filter((f) => f.endsWith(".part"))).toEqual([]);
	};
	await refuse(Buffer.from("not a zip at all, just text"), /не архив/);
	await refuse(zip([{ name: "readme.txt", data: "hi" }]), /content\.xml/);
	await refuse(
		zip([{ name: "content.xml", data: "<package><rounds>" }]),
		/повреждено/,
	);
	await refuse(
		zip([{ name: "content.xml", data: "<notapack/>" }]),
		/нет элемента package/,
	);
	await refuse(
		zip([
			{
				name: "content.xml",
				data: '<package name="x"><rounds><round name="r"><themes/></round></rounds></package>',
			},
		]),
		/нет вопросов/,
	);
	// A zip bomb: 30 MB of zeros declared honestly is over the content.xml limit…
	await refuse(
		zip([{ name: "content.xml", data: Buffer.alloc(30 * 1024 * 1024) }]),
		/слишком большой/,
	);
	// …and declared as 1 KB it may not inflate past what the directory says.
	await refuse(
		zip([
			{ name: "content.xml", data: Buffer.alloc(8 * 1024 * 1024), size: 1024 },
		]),
		/распаковать|Повреждён/,
	);
	// A media file that lies about its size is cut off while streaming.
	const xml = v4Xml.replace("@мяу.mp3", "@bomb.mp3");
	await refuse(
		zip([
			{ name: "content.xml", data: xml },
			{
				name: "Audio/bomb.mp3",
				data: Buffer.alloc(4 * 1024 * 1024),
				size: 100,
			},
		]),
		/больше заявленного/,
	);
	// A damaged file: the checksum does not match.
	const damaged = zip([{ name: "content.xml", data: v4Xml, store: true }]);
	damaged[200] = (damaged[200] ?? 0) ^ 0xff;
	await refuse(damaged, /Повреждён/);
	// Encrypted entries are not read.
	await refuse(
		zip([{ name: "content.xml", data: v4Xml, flags: 0x801 }]),
		/Зашифрованные/,
	);
});

test("pack limits: too many questions, themes, files", () => {
	const questions = Array.from(
		{ length: 30 },
		(_, i) =>
			`<question price="${i}"><scenario><atom>q</atom></scenario><right><answer>a</answer></right></question>`,
	).join("");
	const themes = Array.from(
		{ length: 40 },
		(_, i) => `<theme name="t${i}"><questions>${questions}</questions></theme>`,
	).join("");
	const rounds = Array.from(
		{ length: 5 },
		(_, i) => `<round name="r${i}"><themes>${themes}</themes></round>`,
	).join("");
	expect(() =>
		parseContent(`<package name="big"><rounds>${rounds}</rounds></package>`),
	).toThrow(/5000/);
	expect(() =>
		parseContent(
			`<package><rounds><round><themes>${themes}<theme name="x"/></themes></round></rounds></package>`,
		),
	).toThrow(/много тем/);
	const many = zip(
		Array.from({ length: 20001 }, (_, i) => ({
			name: `f${i}`,
			data: "",
			store: true,
		})),
	);
	return (async () => {
		const { file, media } = await packFile(many);
		await expect(importPack(file, media)).rejects.toThrow(/много файлов/);
	})();
});

test("the XML reader skips declarations, never expands entities and refuses deep nesting", () => {
	const bomb = `<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;">]><package name="&lol2;"/>`;
	expect(parseXml(bomb).attrs.name).toBe("&lol2;");
	const external = `<!DOCTYPE p [<!ENTITY x SYSTEM "file:///etc/passwd">]><p>&x;</p>`;
	expect(parseXml(external).children).toEqual(["&x;"]);
	expect(() => parseXml(`${"<a>".repeat(100)}${"</a>".repeat(100)}`)).toThrow(
		XmlError,
	);
	expect(() => parseXml("<a></b>")).toThrow(XmlError);
	expect(() => parseXml("<a/><b/>")).toThrow(XmlError);
	expect(parseXml('<siq:package xmlns:siq="x" siq:name="n"/>')).toEqual({
		name: "package",
		attrs: { name: "n" },
		children: [],
	});
});

test("answers match forgivingly but not too much", () => {
	expect(normalize("  «Ёжик»  в тумане! ")).toBe("ежик в тумане");
	expect(matches("ёлка", ["Ёлка"])).toBe(true);
	expect(matches("Elka", ["Ёлка"])).toBe(false);
	expect(matches("Матраскин", ["Матроскин"])).toBe(true);
	expect(matches("Мотроскен", ["Матроскин"])).toBe(false);
	expect(matches("пушкин", ["Александр Сергеевич Пушкин"])).toBe(true);
	expect(matches("Алиса", ["Алиса в Стране чудес / Алиса"])).toBe(true);
	expect(matches("париж", ["Париж (столица Франции)"])).toBe(true);
	expect(matches("1961", ["1962"])).toBe(false);
	expect(matches("9", ["Девять", "9"])).toBe(true);
	expect(matches("", ["что угодно"])).toBe(false);
	expect(matches("кот", ["Кит"])).toBe(false);
});

test("the public file list points at real sources and keeps the pages separate", () => {
	expect(quizPages).toEqual({
		player: "/quiz/",
		spectator: "/quiz/",
		owner: "/quiz/host.html",
		admin: "/quiz/host.html",
		overlay: "/quiz/overlay.html",
	});
	expect(quizSession).toBe("/quiz/session.js");
	const urls = quizFiles.map(([url]) => url);
	expect(new Set(urls).size).toBe(urls.length);
	for (const page of Object.values(quizPages)) expect(urls).toContain(page);
	expect(urls).toContain(quizSession);
	for (const [url, source, mime] of quizFiles) {
		expect(url.startsWith("/quiz/")).toBe(true);
		if (source.startsWith("dist/")) {
			expect(mime).toBe("text/javascript");
			const ts = source.replace(/^dist\//, "").replace(/\.js$/, ".ts");
			expect(existsSync(ts), ts).toBe(true);
		} else expect(statSync(source).isFile(), source).toBe(true);
	}
	// Pages carry no inline scripts or styles: the CSP forbids them.
	for (const [, source, mime] of quizFiles)
		if (mime.startsWith("text/html")) {
			const html = readFileSync(source, "utf8");
			expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
			expect(html).not.toMatch(/\sstyle=|<style/);
			expect(html).not.toMatch(/https?:\/\//);
		}
	// The transport keeps the placeholders the server fills in.
	const shim = readFileSync("games/quiz/public/session.ts", "utf8");
	expect(shim).toContain('const relay = "__SHOWBASE_RELAY__"');
	expect(shim).toContain(
		'const local = "__SHOWBASE_LOCAL__" as unknown as boolean',
	);
	for (const page of ["play", "host", "overlay", "ui", "session"]) {
		const source = readFileSync(`games/quiz/public/${page}.ts`, "utf8");
		expect(source).not.toMatch(/\balert\(|\bconfirm\(|\bprompt\(/);
		expect(source).not.toMatch(/innerHTML/);
	}
});
