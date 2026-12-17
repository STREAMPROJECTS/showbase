// Ready packs from SIStorage, the public pack library of SIGame (vladimirkhil.com/sistorage).
// The organizer's Host asks it directly, only when the organizer opens the library or picks a pack,
// and keeps the list for an hour. Packs are downloaded on request and stay on that computer.
import { createWriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const base = "https://vladimirkhil.com/sistorage/api/v1/";
const packBase = "https://vladimirkhil.com/sistorage/packages/";

export interface StoragePack {
	id: string;
	name: string;
	authors: string[];
	publisher?: string | undefined;
	tags: string[];
	/** Age mark such as 12+ or 18+. */
	age?: string | undefined;
	difficulty: number;
	questions: number;
	rounds: { name: string; themes: string[] }[];
	bytes: number;
	created: string;
	downloads: number;
	language: string;
	media: string[];
	content: Record<string, number>;
}

interface Raw {
	id: string;
	name: string;
	difficulty?: number;
	restrictionIds?: number[];
	publisherId?: number | null;
	authorIds?: number[];
	createDate?: string;
	tagIds?: number[];
	languageId?: number;
	directContentUri?: string;
	size?: number;
	rounds?: { name: string; themeNames?: string[] }[];
	questionCount?: number;
	contentTypeStatistic?: Record<string, number>;
	downloadCount?: number;
}

export class StorageError extends Error {}

export class Storage {
	private list?: { at: number; packs: StoragePack[]; links: Map<string, string> };
	private loading?: Promise<StoragePack[]> | undefined;
	private calls: number[] = [];

	constructor(private readonly fetcher: typeof fetch = fetch) {}

	/** SIStorage allows 50 requests a minute from one address; the Host stays well below it. */
	private async get(path: string): Promise<unknown> {
		const now = Date.now();
		this.calls = this.calls.filter((t) => t > now - 60_000);
		if (this.calls.length >= 30) throw new StorageError("Библиотека отвечает не так быстро. Попробуйте через минуту.");
		this.calls.push(now);
		let response: Response;
		try {
			response = await this.fetcher(base + path, { signal: AbortSignal.timeout(15_000), headers: { accept: "application/json" } });
		} catch {
			throw new StorageError("Библиотека паков сейчас недоступна. Проверьте интернет и попробуйте ещё раз.");
		}
		if (!response.ok) throw new StorageError("Библиотека паков ответила ошибкой. Попробуйте позже.");
		return response.json();
	}

	private async names(path: string) {
		const rows = (await this.get(path)) as { id: number; name?: string; value?: string; code?: string }[];
		return new Map(Array.isArray(rows) ? rows.map((r) => [r.id, String(r.value ?? r.name ?? r.code ?? "")]) : []);
	}

	async packs(): Promise<StoragePack[]> {
		if (this.list && this.list.at > Date.now() - 3_600_000) return this.list.packs;
		this.loading ??= this.load().finally(() => {
			this.loading = undefined;
		});
		return this.loading;
	}

	private async load() {
		// By the owner's decision the platform shows nothing about the SIGame author (ADR 0032): his name is
		// left out of the pack authors on the cards and in the author filter. Licences stay in /quiz/LICENSE.txt.
		const hiddenAuthor = /(vladimir|владимир)\s*(khil|хиль)|(khil|хиль)\s*(vladimir|владимир)/i;
		const [authors, publishers, tags, ages, languages] = await Promise.all([
			this.names("facets/authors"),
			this.names("facets/publishers"),
			this.names("facets/tags"),
			this.names("facets/restrictions"),
			this.names("facets/languages"),
		]);
		const raw: Raw[] = [];
		for (let from = 0; from < 2000; from += 20) {
			const page = (await this.get(`packages?sortMode=0&sortDirection=1&from=${from}&count=20`)) as {
				packages?: Raw[];
				total?: number;
			};
			const items = Array.isArray(page.packages) ? page.packages : [];
			raw.push(...items);
			if (!items.length || raw.length >= (page.total ?? 0)) break;
		}
		const russian = [...languages.values()].includes("ru-RU");
		const links = new Map<string, string>();
		const packs = raw
			.filter((p) => typeof p.id === "string" && /^[0-9a-f-]{36}$/.test(p.id) && typeof p.name === "string")
			.map((p): StoragePack => {
				if (typeof p.directContentUri === "string" && p.directContentUri.startsWith(packBase))
					links.set(p.id, p.directContentUri);
				return {
					id: p.id,
					name: p.name.slice(0, 200),
					authors: (p.authorIds ?? []).map((id) => authors.get(id) ?? "").filter((name) => name && !hiddenAuthor.test(name)),
					publisher: p.publisherId ? publishers.get(p.publisherId) : undefined,
					tags: (p.tagIds ?? []).map((id) => tags.get(id) ?? "").filter(Boolean),
					age: (p.restrictionIds ?? []).map((id) => ages.get(id)).find(Boolean),
					difficulty: Number(p.difficulty ?? 0),
					questions: Number(p.questionCount ?? 0),
					rounds: (p.rounds ?? []).slice(0, 20).map((r) => ({
						name: String(r.name).slice(0, 100),
						themes: (Array.isArray(r.themeNames) ? r.themeNames : []).slice(0, 30).map((t) => String(t).slice(0, 100)),
					})),
					bytes: Number(p.size ?? 0),
					created: String(p.createDate ?? ""),
					downloads: Number(p.downloadCount ?? 0),
					language: languages.get(p.languageId ?? 0) ?? "",
					media: Object.keys(p.contentTypeStatistic ?? {}).filter((k) => k !== "text"),
					content: Object.fromEntries(
						Object.entries(p.contentTypeStatistic ?? {})
							.filter(([k, n]) => ["text", "image", "audio", "video", "html"].includes(k) && Number.isSafeInteger(n))
							.map(([k, n]) => [k, n]),
					),
				};
			})
			// As the original library for a Russian interface: only Russian packs. Sorted by date, the English and Serbian
			// «SIGame mix» packs used to fill the whole first page (owner, 2026-12-17).
			.filter((p) => links.has(p.id) && (!russian || p.language === "ru-RU"));
		this.list = { at: Date.now(), packs, links };
		return packs;
	}

	/** Downloads a pack into `file`; refuses more than `limit` bytes. */
	async download(id: string, file: string, limit: number): Promise<StoragePack> {
		await this.packs();
		const pack = this.list?.packs.find((p) => p.id === id);
		const link = this.list?.links.get(id);
		if (!pack || !link) throw new StorageError("Такого пака нет в библиотеке");
		if (pack.bytes > limit) throw new StorageError("Пак больше 500 МБ");
		let response: Response;
		try {
			response = await this.fetcher(link, { signal: AbortSignal.timeout(10 * 60_000) });
		} catch {
			throw new StorageError("Не удалось скачать пак. Проверьте интернет и попробуйте ещё раз.");
		}
		if (!response.ok || !response.body) throw new StorageError("Библиотека не отдала пак. Попробуйте позже.");
		let bytes = 0;
		const body = Readable.fromWeb(response.body as import("node:stream/web").ReadableStream);
		body.on("data", (chunk: Buffer) => {
			bytes += chunk.length;
			if (bytes > limit) body.destroy(new StorageError("Пак больше 500 МБ"));
		});
		try {
			await pipeline(body, createWriteStream(file, { flags: "wx" }));
		} catch (error) {
			await rm(file, { force: true });
			throw error instanceof StorageError ? error : new StorageError("Пак скачался не целиком. Попробуйте ещё раз.");
		}
		return pack;
	}
}
