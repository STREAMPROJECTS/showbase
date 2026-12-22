// «Своя игра»: unpacking SIQ packs (v4, v5) for the original engine, packs made in the lobby,
// hostile archives and the public file list.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { quizFiles, quizPages, quizSession } from "../games/quiz/files.js";
import { testPack } from "./fixtures/quiz-draft.js";
import { PackError, parseContent, storeContent, unpackPack } from "../games/quiz/siq.js";
import { cleanDraft, contentXml, DraftError } from "../games/quiz/write.js";
import { parseXml, XmlError } from "../games/quiz/xml.js";
import { mp3, png, v4Pack, v4Xml, v5Pack, v5Xml } from "./fixtures/quiz-packs.js";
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
test("a v4 pack is unpacked for the engine: content.xml, Texts/ and every media file by sha256", async () => {
	const { dir, file, media } = await packFile(v4Pack());
	const packs = join(dir, "packs");
	const pack = await unpackPack(file, media, packs);
	expect(pack.name).toBe("Пак четвёртой версии");
	expect(pack.authors).toEqual(["Автор Один", "Автор Два"]);
	expect(pack.publisher).toBe("Тестовое издательство");
	expect(pack.id).toMatch(/^[0-9a-f]{64}$/);
	expect([pack.rounds, pack.questions]).toEqual([2, 12]);
	expect(readFileSync(join(packs, pack.id, "content.xml"), "utf8")).toBe(v4Xml);
	expect(readFileSync(join(packs, pack.id, "Texts", "authors.xml"), "utf8")).toBe("<authors/>");
	// Archive names stay as SIGame wrote them (the engine matches escaped and plain names itself).
	const image = pack.files[`Images/${encodeURIComponent("кот рыжий.png")}`] as string;
	const audio = pack.files["Audio/мяу.mp3"] as string;
	expect(Object.keys(pack.files).sort()).toEqual([`Images/${encodeURIComponent("кот рыжий.png")}`, "Audio/мяу.mp3"].sort());
	expect(pack.media[image]).toEqual({ kind: "image", mime: "image/png", bytes: png.length });
	expect(pack.media[audio]).toEqual({ kind: "audio", mime: "audio/mpeg", bytes: mp3.length });
	expect(readFileSync(join(media, image))).toEqual(png);
	expect(readFileSync(join(media, audio))).toEqual(mp3);
	// An SVG is never served; no temporary parts remain.
	expect(readdirSync(media).sort()).toEqual([image, audio].sort());
});

test("a v5 pack: the counts for the library and the media of every kind", async () => {
	const { dir, file, media } = await packFile(v5Pack());
	const pack = await unpackPack(file, media, join(dir, "packs"));
	expect(pack.name).toBe("Пак пятой версии");
	expect([pack.rounds, pack.questions]).toEqual([1, 8]);
	expect(Object.keys(pack.files).sort()).toEqual(["Audio/звук.mp3", "Images/картинка.png", "Images/ответ.png", "Video/clip.mp4"]);
	expect(
		Object.values(pack.media)
			.map((m) => m.mime)
			.sort(),
	).toEqual(["audio/mpeg", "image/png", "image/png", "video/mp4"]);
	const parsed = parseContent(v5Xml);
	expect(parsed.rounds[0]?.themes[0]?.questions[1]).toMatchObject({ type: "secret", theme: "Секретная тема" });
});

const oneQuestion = (...items: string[]) =>
	`<package name="Пак" version="5"><rounds><round name="Р"><themes><theme name="Т"><questions><question price="100"><params><param name="question" type="content">${items
		.map((name) => `<item type="image" isRef="True">${name}</item>`)
		.join("")}</param></params><right><answer>да</answer></right></question></questions></theme></themes></round></rounds></package>`;
test("names written by old archivers keep their pictures; what the archive does not hold is counted", async () => {
	const content = { name: "content.xml", data: oneQuestion("кот.png", "нет такого.png", "схема.svg") };
	const raw = (bytes: Buffer) => bytes.toString("latin1");
	const cat866 = Buffer.concat([Buffer.from("Images/"), Buffer.from([0xaa, 0xae, 0xe2]), Buffer.from(".png")]);
	for (const [title, name] of [
		["UTF-8 without its flag", raw(Buffer.from("Images/кот.png"))],
		["the DOS code page", raw(cat866)],
		["the slash of Windows", raw(Buffer.from("Images\\кот.png"))],
	] as const) {
		const { dir, file, media } = await packFile(zip([content, { name, data: png, flags: 0 }, { name: "Images/схема.svg", data: "<svg/>" }]));
		const pack = await unpackPack(file, media, join(dir, "packs"));
		expect(Object.keys(pack.files), title).toEqual(["Images/кот.png"]);
		expect(pack.missing, title).toBe(2);
	}
	const { dir, file, media } = await packFile(v5Pack());
	expect(await unpackPack(file, media, join(dir, "packs"))).not.toHaveProperty("missing");
});

test("a refused pack leaves nothing behind and takes nothing from the others", async () => {
	const good = await packFile(zip([{ name: "content.xml", data: oneQuestion("a.png") }, { name: "Images/a.png", data: png }]));
	const packs = join(good.dir, "packs");
	await unpackPack(good.file, good.media, packs);
	const before = [readdirSync(good.media), readdirSync(packs)];
	const bytes = zip([
		{ name: "content.xml", data: oneQuestion("a.png", "b.png", "c.png") },
		{ name: "Images/a.png", data: png },
		{ name: "Images/b.png", data: "BBBB", store: true },
		{ name: "Images/c.png", data: "CCCC", store: true },
	]);
	bytes[bytes.indexOf("CCCC")] = 0x44;
	const bad = join(good.dir, "bad.siq");
	await writeFile(bad, bytes);
	await expect(unpackPack(bad, good.media, packs)).rejects.toThrow(PackError);
	expect([readdirSync(good.media), readdirSync(packs)]).toEqual(before);
	// Fifty small files that promise more than a disk gives.
	const { file, media, dir } = await packFile(
		zip([{ name: "content.xml", data: oneQuestion("0.png") }, ...Array.from({ length: 11 }, (_, i) => ({ name: `Images/${i}.png`, data: "x", size: 100 * 1024 * 1024 }))]),
	);
	await expect(unpackPack(file, media, join(dir, "packs"))).rejects.toThrow(/больше 1 ГБ/);
	expect(existsSync(media)).toBe(false);
});

test("the same media in two packs is stored once", async () => {
	const dir = await temp();
	const media = join(dir, "media");
	const a = join(dir, "a.siq");
	const b = join(dir, "b.siq");
	await writeFile(a, v5Pack());
	await writeFile(b, v5Pack({ video: Buffer.alloc(1000, 9) }));
	const first = await unpackPack(a, media, join(dir, "packs"));
	const second = await unpackPack(b, media, join(dir, "packs"));
	expect(first.id).not.toBe(second.id);
	const shared = Object.keys(first.media).filter((k) => k in second.media);
	expect(shared).toHaveLength(3);
	expect(readdirSync(media)).toHaveLength(5);
});

test("a pack made in the lobby is written in format 5 and reads back", async () => {
	const dir = await temp();
	const draft = cleanDraft({
		name: "  Мой   пак ",
		authors: ["Paracetamol", ""],
		rounds: [
			{
				name: "Первый",
				themes: [
					{
						name: "Тема <1> & «кавычки»",
						questions: [
							{ price: 100, text: "Вопрос\u0001 с <тегом>", right: ["Ответ", " "], type: "simple" },
							{ price: 200, text: "Кот", right: ["Мяу"], type: "secret", theme: "Секрет", cost: 300 },
							{ price: 300, text: "", right: [] },
						],
					},
					{ name: "", questions: [] },
				],
			},
			{ name: "Финал", final: true, themes: [{ name: "Последняя", questions: [{ price: 500, text: "Финальный", right: ["Да"], type: "stake" }] }] },
		],
	});
	expect(draft.name).toBe("Мой пак");
	expect(draft.rounds[0]?.themes).toHaveLength(1);
	expect(draft.rounds[0]?.themes[0]?.questions).toHaveLength(2);
	// The final round has no prices or special questions.
	expect(draft.rounds[1]?.themes[0]?.questions[0]).toMatchObject({ price: 0, type: "simple" });
	const xml = contentXml(draft, new Date("2026-12-10T00:00:00Z"));
	expect(xml).toContain('<package name="Мой пак" version="5" date="2026-12-10"');
	expect(xml).toContain("Тема &lt;1&gt; &amp; «кавычки»");
	expect(xml).not.toContain("\u0001");
	expect(xml).toContain('<question price="200" type="secret"><params><param name="theme">Секрет</param><param name="price" type="numberSet"><numberSet minimum="300" maximum="300" /></param>');
	const parsed = parseContent(xml);
	expect(parsed.rounds.map((r) => [r.name, r.final])).toEqual([
		["Первый", false],
		["Финал", true],
	]);
	expect(parsed.rounds[0]?.themes[0]?.questions[1]).toMatchObject({ type: "secret", theme: "Секрет" });
	const stored = await storeContent(xml, join(dir, "packs"));
	expect([stored.rounds, stored.questions, stored.files, stored.media]).toEqual([2, 3, {}, {}]);
	expect(readFileSync(join(dir, "packs", stored.id, "content.xml"), "utf8")).toBe(xml);
	// What cannot be written is refused with a reason.
	expect(() => cleanDraft({ name: "", rounds: [] })).toThrow(DraftError);
	expect(() => cleanDraft({ name: "x", rounds: [{ themes: [{ name: "t", questions: [{ text: "без ответа", right: [] }] }] }] })).toThrow(/Нет ответа/);
	expect(() => cleanDraft({ name: "x", rounds: [{ themes: [{ name: "", questions: [{ text: "q", right: ["a"] }] }] }] })).toThrow(/Назовите/);
	expect(() => cleanDraft({ name: "x", rounds: Array.from({ length: 11 }, () => ({ themes: [] })) })).toThrow(/10 раундов/);
});

test("the editor writes a valid format-5 pack with a final round", () => {
	const parsed = parseContent(contentXml(testPack));
	expect(parsed.authors).toEqual(["Paracetamol"]);
	expect(parsed.rounds.length).toBeGreaterThanOrEqual(2);
	expect(parsed.rounds.at(-1)?.final).toBe(true);
});

test("broken and hostile packs are refused with a clear reason", async () => {
	const refuse = async (bytes: Buffer, reason: RegExp) => {
		const { file, media } = await packFile(bytes);
		const error = await unpackPack(file, media, join(media, "..", "packs")).catch((e: unknown) => e);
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
		await expect(unpackPack(file, media, join(media, "..", "packs"))).rejects.toThrow(/много файлов/);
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

test("the public file list points at real sources and keeps the pages separate", () => {
	expect(quizPages).toEqual({
		player: "/quiz/",
		spectator: "/quiz/",
		owner: "/quiz/host.html",
		admin: "/quiz/host.html",
	});
	// No OBS scene for «Своя игра» (owner, 2026-12-17).
	expect(quizPages).not.toHaveProperty("overlay");
	expect(quizSession).toBe("/quiz/session.js");
	const urls = quizFiles.map(([url]) => url);
	expect(new Set(urls).size).toBe(urls.length);
	for (const page of Object.values(quizPages)) expect(urls).toContain(page);
	expect(urls).toContain(quizSession);
	// The table is the built SIGame client with its GPL license; it loads our session script first.
	expect(urls).toEqual(expect.arrayContaining(["/quiz/LICENSE.txt", "/quiz/config.js", "/quiz/sigame-session.js"]));
	expect(urls.filter((url) => /^\/quiz\/main\.[0-9a-f]+\.js$/.test(url))).toHaveLength(1);
	const table = readFileSync("games/sigame/web/dist/index.html", "utf8");
	const order = ['<script type="module" src="sigame-session.js"></script>', 'src="config.js"', 'src="main.'].map((s) => table.indexOf(s));
	expect(order[0]).toBeGreaterThan(0);
	expect(order).toEqual([...order].sort((a, b) => a - b));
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
	for (const page of ["host", "ui", "session", "sigame-session"]) {
		const source = readFileSync(`games/quiz/public/${page}.ts`, "utf8");
		expect(source).not.toMatch(/\balert\(|\bconfirm\(|\bprompt\(/);
		expect(source).not.toMatch(/innerHTML/);
	}
});
