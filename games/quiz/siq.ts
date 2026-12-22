// Packs in the open SIQ format (a ZIP with content.xml and media folders), versions 4 and 5.
// Our own reader: it keeps only what «Своя игра» plays and refuses anything oversized.
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, open, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
	MediaKind,
	PackQuestion,
	Placement,
	PriceSet,
	QuestionType,
	StoredPack,
} from "./model.js";
import {
	child,
	elements,
	parseXml,
	textOf,
	type XmlElement,
	XmlError,
} from "./xml.js";
import {
	readDirectory,
	readEntry,
	streamEntry,
	type ZipEntry,
	ZipError,
} from "./zip.js";

export const packLimits = {
	packBytes: 500 * 1024 * 1024,
	contentBytes: 20 * 1024 * 1024,
	mediaBytes: 100 * 1024 * 1024,
	/** All the files of a pack together, unpacked: a small archive must not fill the organizer's disk. */
	unpackedBytes: 1024 * 1024 * 1024,
	entries: 20000,
	questions: 5000,
	rounds: 20,
	themes: 40,
	perTheme: 30,
};

export class PackError extends Error {}

const mimes: Record<MediaKind, Record<string, string>> = {
	image: {
		jpg: "image/jpeg",
		jpeg: "image/jpeg",
		jfif: "image/jpeg",
		png: "image/png",
		gif: "image/gif",
		webp: "image/webp",
		avif: "image/avif",
		bmp: "image/bmp",
	},
	audio: {
		mp3: "audio/mpeg",
		ogg: "audio/ogg",
		oga: "audio/ogg",
		opus: "audio/ogg",
		wav: "audio/wav",
		m4a: "audio/mp4",
		aac: "audio/aac",
		flac: "audio/flac",
		weba: "audio/webm",
	},
	video: {
		mp4: "video/mp4",
		m4v: "video/mp4",
		webm: "video/webm",
		ogv: "video/ogg",
		mov: "video/quicktime",
	},
};
const folders: Record<MediaKind, string> = {
	image: "images",
	audio: "audio",
	video: "video",
};

/** A media reference before the file is found in the archive. */
type Ref = {
	kind: MediaKind;
	ref: string;
	placement?: Placement | undefined;
	duration?: number | undefined;
};
type RawItem =
	| { kind: "text"; text: string; placement?: Placement | undefined }
	| Ref;
type RawQuestion = Omit<PackQuestion, "content" | "answer"> & {
	content: RawItem[];
	answer: RawItem[];
};
type RawRound = {
	name: string;
	final: boolean;
	themes: {
		name: string;
		comment?: string | undefined;
		questions: RawQuestion[];
	}[];
};

const clip = (value: string, max: number) => {
	const text = value.replace(/\s+/g, " ").trim();
	return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};
const block = (value: string, max: number) => {
	const text = value
		.replace(/\r\n?/g, "\n")
		.replace(/[ \t]+/g, " ")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
	return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};
const placement = (value: string | undefined): Placement | undefined =>
	value === "replic" || value === "background" || value === "screen"
		? value
		: undefined;

function duration(value: string | undefined) {
	if (!value) return undefined;
	const clock = /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(value.trim());
	if (clock) {
		const ms =
			(Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3])) *
			1000;
		return ms > 0 ? Math.min(ms, 600000) : undefined;
	}
	const seconds = Number(value);
	return Number.isFinite(seconds) && seconds > 0
		? Math.min(Math.round(seconds * 1000), 600000)
		: undefined;
}

export function typeName(name: string | undefined): QuestionType {
	switch ((name ?? "").trim().toLowerCase()) {
		case "stake":
		case "auction":
			return "stake";
		case "stakeall":
			return "stakeAll";
		case "secret":
		case "cat":
		case "bagcat":
			return "secret";
		case "secretpublicprice":
			return "secretPublicPrice";
		case "secretnoquestion":
			return "secretNoQuestion";
		case "norisk":
		case "sponsored":
			return "noRisk";
		case "forall":
			return "forAll";
		default:
			return "simple";
	}
}

function int(value: string | undefined) {
	const n = Number((value ?? "").trim());
	return Number.isSafeInteger(n) ? n : undefined;
}
function set(min: number, max: number, step: number): PriceSet | undefined {
	if (min < 0 || max < min || max > 1_000_000) return undefined;
	const span = max - min;
	return {
		min,
		max,
		step: span === 0 ? 0 : step > 0 && step <= span ? step : span,
	};
}
// v4 cost: "500" fixed, "0" min-or-max of the round, "[100;500]/100" a range.
function cost(value: string, round: number[]): PriceSet | undefined {
	const trimmed = value.trim();
	const range = /^\[\s*(-?\d+)\s*;\s*(-?\d+)\s*\](?:\s*\/\s*(\d+))?$/.exec(
		trimmed,
	);
	if (range)
		return set(Number(range[1]), Number(range[2]), Number(range[3] ?? 0));
	const n = int(trimmed);
	if (n === undefined) return undefined;
	if (n === 0) {
		const prices = round.filter((p) => p > 0);
		if (!prices.length) return undefined;
		return set(Math.min(...prices), Math.max(...prices), 0);
	}
	return set(n, n, 0);
}

function v5Items(param: XmlElement | undefined): RawItem[] {
	const out: RawItem[] = [];
	for (const item of elements(param, "item")) {
		const type = (item.attrs.type ?? "text").toLowerCase();
		const value = textOf(item);
		const where = placement(item.attrs.placement);
		if (type === "text") {
			const text = block(value, 4000);
			if (text) out.push({ kind: "text", text, placement: where });
			continue;
		}
		const kind: MediaKind | undefined =
			type === "image"
				? "image"
				: type === "audio" || type === "voice"
					? "audio"
					: type === "video"
						? "video"
						: undefined;
		if (!kind) continue;
		if (String(item.attrs.isRef).toLowerCase() !== "true") {
			out.push({
				kind: "text",
				text: "(файл по внешней ссылке — откройте его сами)",
				placement: where,
			});
			continue;
		}
		out.push({
			kind,
			ref: value.trim(),
			placement: where,
			duration: duration(item.attrs.duration),
		});
	}
	return out;
}

function v4Atoms(scenario: XmlElement | undefined) {
	const content: RawItem[] = [];
	const answer: RawItem[] = [];
	let target = content;
	for (const atom of elements(scenario, "atom")) {
		const type = (atom.attrs.type ?? "text").toLowerCase();
		if (type === "marker") {
			target = answer;
			continue;
		}
		const value = textOf(atom);
		if (type === "text" || type === "say") {
			const text = block(value, 4000);
			if (text)
				target.push({
					kind: "text",
					text,
					placement: type === "say" ? "replic" : undefined,
				});
			continue;
		}
		const kind: MediaKind | undefined =
			type === "image"
				? "image"
				: type === "voice" || type === "audio"
					? "audio"
					: type === "video"
						? "video"
						: undefined;
		if (!kind) continue;
		const ref = value.trim();
		if (!ref.startsWith("@")) {
			target.push({
				kind: "text",
				text: "(файл по внешней ссылке — откройте его сами)",
			});
			continue;
		}
		target.push({
			kind,
			ref: ref.slice(1),
			duration: duration(atom.attrs.time),
		});
	}
	return { content, answer };
}

const answers = (node: XmlElement | undefined) =>
	elements(node, "answer")
		.map((a) => clip(textOf(a), 300))
		.filter(Boolean)
		.slice(0, 20);

function question(
	node: XmlElement,
	roundPrices: number[],
): RawQuestion | undefined {
	const price = int(node.attrs.price) ?? -1;
	const legacy = child(node, "type");
	const legacyName = legacy?.attrs.name;
	const name = node.attrs.type ?? legacyName;
	let type = typeName(name);
	const lower = (name ?? "").toLowerCase();
	let theme: string | undefined;
	let priceSet: PriceSet | undefined;
	let selection: "any" | "exceptCurrent" | undefined;
	let content: RawItem[];
	let answer: RawItem[];
	const params = child(node, "params");
	if (params) {
		const list = elements(params, "param");
		const param = (key: string) =>
			list.find(
				(p) => (p.attrs.name ?? "").toLowerCase() === key.toLowerCase(),
			);
		content = v5Items(param("question"));
		answer = v5Items(param("answer"));
		const themeParam = param("theme");
		if (themeParam) theme = clip(textOf(themeParam), 200) || undefined;
		const priceParam = param("price");
		const numbers = child(priceParam, "numberSet");
		if (numbers) {
			const min = int(numbers.attrs.minimum) ?? 0;
			const max = int(numbers.attrs.maximum) ?? min;
			priceSet = set(min, max, int(numbers.attrs.step) ?? 0);
		} else if (priceParam) {
			const fixed = int(textOf(priceParam));
			if (fixed !== undefined) priceSet = set(fixed, fixed, 0);
		}
		const mode = (textOf(param("selectionMode")) || "").trim();
		if (mode === "any" || mode === "exceptCurrent") selection = mode;
	} else {
		({ content, answer } = v4Atoms(child(node, "scenario")));
		const typeParams = elements(legacy, "param");
		const param = (key: string) =>
			typeParams.find((p) => (p.attrs.name ?? "").toLowerCase() === key)
				?.children.length
				? textOf(
						typeParams.find((p) => (p.attrs.name ?? "").toLowerCase() === key),
					)
				: undefined;
		if (lower === "cat" || lower === "bagcat") {
			theme = clip(param("theme") ?? "", 200) || undefined;
			const value = param("cost");
			if (value !== undefined) priceSet = cost(value, roundPrices);
			selection = "exceptCurrent";
			if (lower === "bagcat") {
				const self = (param("self") ?? "").trim().toLowerCase();
				if (self === "true") selection = "any";
				const knows = (param("knows") ?? "after").trim().toLowerCase();
				if (knows === "before") type = "secretPublicPrice";
				else if (knows === "never") type = "secretNoQuestion";
			}
		}
	}
	if (
		type === "secret" ||
		type === "secretPublicPrice" ||
		type === "secretNoQuestion"
	) {
		selection ??= "exceptCurrent";
		priceSet ??= price > 0 ? { min: price, max: price, step: 0 } : undefined;
		if (!priceSet) return undefined;
	}
	const comments = clip(textOf(child(child(node, "info"), "comments")), 500);
	const right = answers(child(node, "right"));
	return {
		price,
		type,
		theme,
		priceSet,
		selection,
		content,
		answer,
		right,
		wrong: answers(child(node, "wrong")),
		comment: comments || undefined,
	};
}

/** content.xml → rounds with media still named by file. Empty cells stay as price -1. */
export function parseContent(xml: string) {
	let root: XmlElement;
	try {
		root = parseXml(xml);
	} catch (error) {
		throw new PackError(
			error instanceof XmlError
				? `Описание пака повреждено: ${error.message}`
				: "Описание пака повреждено",
		);
	}
	if (root.name !== "package")
		throw new PackError("Это не пак вопросов: нет элемента package");
	const info = child(root, "info");
	const authors = elements(child(info, "authors"), "author")
		.map((a) => clip(textOf(a), 100))
		.filter(Boolean)
		.slice(0, 10);
	const rounds: RawRound[] = [];
	let questions = 0;
	const roundNodes = elements(child(root, "rounds"), "round");
	if (roundNodes.length > packLimits.rounds)
		throw new PackError("В паке слишком много раундов");
	for (const roundNode of roundNodes) {
		const themeNodes = elements(child(roundNode, "themes"), "theme");
		if (themeNodes.length > packLimits.themes)
			throw new PackError("В раунде слишком много тем");
		const prices = themeNodes.flatMap((t) =>
			elements(child(t, "questions"), "question").map(
				(q) => int(q.attrs.price) ?? -1,
			),
		);
		const themes = themeNodes.map((themeNode) => {
			const nodes = elements(child(themeNode, "questions"), "question");
			if (nodes.length > packLimits.perTheme)
				throw new PackError("В теме слишком много вопросов");
			questions += nodes.length;
			if (questions > packLimits.questions)
				throw new PackError("В паке больше 5000 вопросов");
			const comment = clip(
				textOf(child(child(themeNode, "info"), "comments")),
				300,
			);
			return {
				name: clip(themeNode.attrs.name ?? "", 200) || "Без названия",
				comment: comment || undefined,
				questions: nodes.map(
					(q) =>
						question(q, prices) ?? {
							price: -1,
							type: "simple" as const,
							content: [],
							answer: [],
							right: [],
							wrong: [],
						},
				),
			};
		});
		rounds.push({
			name:
				clip(roundNode.attrs.name ?? "", 200) || `Раунд ${rounds.length + 1}`,
			final: (roundNode.attrs.type ?? "").toLowerCase() === "final",
			themes,
		});
	}
	if (!questions) throw new PackError("В паке нет вопросов");
	return {
		name: clip(root.attrs.name ?? "", 200) || "Пак без названия",
		authors,
		date: clip(root.attrs.date ?? "", 40) || undefined,
		publisher: clip(root.attrs.publisher ?? "", 100) || undefined,
		rounds,
	};
}

function safeDecode(value: string) {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

/** Finds the archive entry for a reference: raw and percent-decoded names, then case-insensitive. */
export function mediaIndex(entries: ZipEntry[]) {
	const index = new Map<string, ZipEntry>();
	for (const entry of entries) {
		const slash = entry.name.indexOf("/");
		if (slash < 0 || entry.name.endsWith("/")) continue;
		const folder = entry.name.slice(0, slash).toLowerCase();
		const kind = (Object.keys(folders) as MediaKind[]).find(
			(k) => folders[k] === folder,
		);
		if (!kind) continue;
		const file = entry.name.slice(slash + 1);
		for (const key of [file, safeDecode(file)]) {
			index.set(`${kind}/${key}`, entry);
			if (!index.has(`${kind}/~${key.toLowerCase()}`))
				index.set(`${kind}/~${key.toLowerCase()}`, entry);
		}
	}
	return (kind: MediaKind, ref: string) => {
		for (const key of [ref, safeDecode(ref)]) {
			const hit =
				index.get(`${kind}/${key}`) ??
				index.get(`${kind}/~${key.toLowerCase()}`);
			if (hit) return hit;
		}
		return undefined;
	};
}

export function mimeOf(kind: MediaKind, name: string) {
	const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
	return mimes[kind][ext];
}

async function fileHash(path: string) {
	const hash = createHash("sha256");
	for await (const chunk of createReadStream(path))
		hash.update(chunk as Buffer);
	return hash.digest("hex");
}

/** Counts of a parsed pack for the library list. */
function counts(parsed: ReturnType<typeof parseContent>) {
	let questions = 0;
	for (const round of parsed.rounds)
		for (const theme of round.themes)
			questions += theme.questions.filter((q) => q.price >= 0).length;
	return { rounds: parsed.rounds.length, questions };
}

/** The pictures, sounds and videos the questions name and the archive does not hold (or holds in a format no browser opens). */
function missing(parsed: ReturnType<typeof parseContent>, kept: ZipEntry[]) {
	const find = mediaIndex(kept);
	const lost = new Set<string>();
	for (const round of parsed.rounds)
		for (const theme of round.themes)
			for (const q of theme.questions)
				for (const item of [...q.content, ...q.answer])
					if (item.kind !== "text" && item.ref && !find(item.kind, item.ref)) lost.add(`${item.kind}/${item.ref}`);
	return lost.size ? { missing: lost.size } : {};
}

async function writeNew(path: string, data: Buffer | string) {
	const temp = `${path}.${randomUUID()}.part`;
	await writeFile(temp, data);
	await rename(temp, path);
}

/**
 * Unpacks a pack for the original SIGame engine: content.xml (and Texts/) into `<packsDir>/<sha256>/`,
 * every media file into `<mediaDir>/<sha256 of the file>`. The archive is left where it is.
 */
export async function unpackPack(
	path: string,
	mediaDir: string,
	packsDir: string,
): Promise<StoredPack> {
	const info = await stat(path);
	if (info.size > packLimits.packBytes) throw new PackError("Пак больше 500 МБ");
	let directory: Awaited<ReturnType<typeof readDirectory>>;
	try {
		directory = await readDirectory(path, {
			entries: packLimits.entries,
			directoryBytes: 8 * 1024 * 1024,
		});
	} catch (error) {
		throw new PackError(error instanceof ZipError ? error.message : "Это не архив пака");
	}
	const content = directory.entries.find((e) => e.name.toLowerCase() === "content.xml");
	if (!content) throw new PackError("В архиве нет content.xml — это не пак вопросов");
	let xml: Buffer;
	try {
		xml = await readEntry(path, content, packLimits.contentBytes);
	} catch (error) {
		throw new PackError(error instanceof ZipError ? error.message : "Не удалось прочитать content.xml");
	}
	const parsed = parseContent(xml.toString("utf8"));
	if (directory.entries.reduce((sum, entry) => sum + entry.size, 0) > packLimits.unpackedBytes)
		throw new PackError("Файлы пака после распаковки больше 1 ГБ");
	const id = await fileHash(path);
	const folder = join(packsDir, id);
	// What this call creates goes away with it when the pack is refused; what other packs use stays.
	const created: string[] = existsSync(folder) ? [] : [folder];
	try {
		return await store();
	} catch (error) {
		for (const file of created) await rm(file, { recursive: true, force: true }).catch(() => {});
		throw error;
	}

	async function store(): Promise<StoredPack> {
		await mkdir(join(folder, "Texts"), { recursive: true });
		await mkdir(mediaDir, { recursive: true });
		await writeNew(join(folder, "content.xml"), xml);
		for (const entry of directory.entries) {
			const name = entry.name.toLowerCase();
			if ((name === "texts/authors.xml" || name === "texts/sources.xml") && entry.size <= 1024 * 1024)
				await writeNew(join(folder, "Texts", name === "texts/authors.xml" ? "authors.xml" : "sources.xml"), await readEntry(path, entry, 1024 * 1024));
		}
		const files: Record<string, string> = {};
		const media: StoredPack["media"] = {};
		const kept: ZipEntry[] = [];
		for (const entry of directory.entries) {
			const slash = entry.name.indexOf("/");
			if (slash < 1 || entry.name.endsWith("/")) continue;
			const folderName = entry.name.slice(0, slash).toLowerCase();
			const kind = (Object.keys(folders) as MediaKind[]).find((k) => folders[k] === folderName);
			const file = entry.name.slice(slash + 1);
			if (!kind || !file || file.includes("/") || entry.size > packLimits.mediaBytes) continue;
			const mime = mimeOf(kind, file) ?? mimeOf(kind, safeDecode(file));
			if (!mime) continue;
			const temp = join(mediaDir, `.${randomUUID()}.part`);
			const handle = await open(temp, "wx");
			try {
				const { sha256, bytes } = await streamEntry(path, entry, packLimits.mediaBytes, async (chunk) => {
					await handle.write(chunk);
				});
				await handle.close();
				const target = join(mediaDir, sha256);
				if (!existsSync(target)) created.push(target);
				await rename(temp, target).catch(async (error) => {
					await rm(temp, { force: true });
					// The same file of another pack may be open in a game: it is already there.
					if (!existsSync(target)) throw error;
				});
				const canonical = { image: "Images", audio: "Audio", video: "Video" }[kind];
				files[`${canonical}/${file}`] = sha256;
				media[sha256] = { kind, mime, bytes };
				kept.push(entry);
			} catch (error) {
				await handle.close().catch(() => {});
				await rm(temp, { force: true });
				throw new PackError(error instanceof ZipError ? error.message : "Не удалось распаковать файл пака");
			}
		}
		return {
			id,
			name: parsed.name,
			authors: parsed.authors,
			date: parsed.date,
			publisher: parsed.publisher,
			...counts(parsed),
			...missing(parsed, kept),
			bytes: info.size,
			files,
			media,
		};
	}
}

/** Stores a pack written in the lobby (content.xml only) under `<packsDir>/<sha256 of the text>/`. */
export async function storeContent(xml: string, packsDir: string): Promise<StoredPack> {
	const parsed = parseContent(xml);
	const id = createHash("sha256").update(xml).digest("hex");
	const folder = join(packsDir, id);
	await mkdir(folder, { recursive: true });
	await writeNew(join(folder, "content.xml"), xml);
	return {
		id,
		name: parsed.name,
		authors: parsed.authors,
		date: parsed.date,
		publisher: parsed.publisher,
		...counts(parsed),
		bytes: Buffer.byteLength(xml),
		files: {},
		media: {},
	};
}
