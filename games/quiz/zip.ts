// A small reader for the ZIP files packs come in: central directory, stored and deflated entries.
// Every size is checked against the directory before inflating, so a crafted archive cannot
// expand without bound. ZIP64 and encrypted entries are refused.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import { crc32, createInflateRaw, inflateRawSync } from "node:zlib";

export interface ZipEntry {
	name: string;
	method: number;
	crc: number;
	compressed: number;
	size: number;
	offset: number;
}

export class ZipError extends Error {}

export interface ZipLimits {
	entries: number;
	directoryBytes: number;
}

/**
 * Bit 11 says UTF-8, and many programs forget to set it: a name that reads as UTF-8 is UTF-8. Otherwise it is the DOS
 * code page, which Windows and the older archivers use for Russian names.
 */
function entryName(raw: Buffer, utf8: boolean) {
	let name: string;
	try {
		name = new TextDecoder("utf-8", { fatal: !utf8 }).decode(raw);
	} catch {
		name = new TextDecoder("ibm866").decode(raw);
	}
	// Some Windows programs write their own slash.
	return name.replaceAll("\\", "/");
}

async function readAt(file: FileHandle, position: number, length: number) {
	const buffer = Buffer.alloc(length);
	let done = 0;
	while (done < length) {
		const { bytesRead } = await file.read(
			buffer,
			done,
			length - done,
			position + done,
		);
		if (!bytesRead) break;
		done += bytesRead;
	}
	return buffer.subarray(0, done);
}

export async function readDirectory(
	path: string,
	limits: ZipLimits = { entries: 20000, directoryBytes: 8 * 1024 * 1024 },
): Promise<{ entries: ZipEntry[]; bytes: number }> {
	const file = await open(path, "r");
	try {
		const { size } = await file.stat();
		if (size < 22) throw new ZipError("Это не архив пака");
		const tailLength = Math.min(size, 65557);
		const tail = await readAt(file, size - tailLength, tailLength);
		let end = -1;
		for (let i = tail.length - 22; i >= 0; i--)
			if (tail.readUInt32LE(i) === 0x06054b50) {
				end = i;
				break;
			}
		if (end < 0) throw new ZipError("Это не архив пака");
		const count = tail.readUInt16LE(end + 10);
		const directorySize = tail.readUInt32LE(end + 12);
		const directoryOffset = tail.readUInt32LE(end + 16);
		if (
			count === 0xffff ||
			directoryOffset === 0xffffffff ||
			directorySize === 0xffffffff
		)
			throw new ZipError("Архивы ZIP64 не поддерживаются");
		if (count > limits.entries)
			throw new ZipError("В архиве слишком много файлов");
		if (
			directorySize > limits.directoryBytes ||
			directoryOffset + directorySize > size
		)
			throw new ZipError("Повреждён каталог архива");
		const directory = await readAt(file, directoryOffset, directorySize);
		const entries: ZipEntry[] = [];
		let at = 0;
		for (let n = 0; n < count; n++) {
			if (
				at + 46 > directory.length ||
				directory.readUInt32LE(at) !== 0x02014b50
			)
				throw new ZipError("Повреждён каталог архива");
			const flags = directory.readUInt16LE(at + 8);
			const method = directory.readUInt16LE(at + 10);
			const crc = directory.readUInt32LE(at + 16);
			const compressed = directory.readUInt32LE(at + 20);
			const uncompressed = directory.readUInt32LE(at + 24);
			const nameLength = directory.readUInt16LE(at + 28);
			const extraLength = directory.readUInt16LE(at + 30);
			const commentLength = directory.readUInt16LE(at + 32);
			const offset = directory.readUInt32LE(at + 42);
			if (flags & 1)
				throw new ZipError("Зашифрованные архивы не поддерживаются");
			if (
				compressed === 0xffffffff ||
				uncompressed === 0xffffffff ||
				offset === 0xffffffff
			)
				throw new ZipError("Архивы ZIP64 не поддерживаются");
			const raw = directory.subarray(at + 46, at + 46 + nameLength);
			entries.push({
				name: entryName(raw, (flags & 0x800) !== 0),
				method,
				crc,
				compressed,
				size: uncompressed,
				offset,
			});
			at += 46 + nameLength + extraLength + commentLength;
		}
		return { entries, bytes: size };
	} finally {
		await file.close();
	}
}

async function dataStart(path: string, entry: ZipEntry) {
	const file = await open(path, "r");
	try {
		const header = await readAt(file, entry.offset, 30);
		if (header.length < 30 || header.readUInt32LE(0) !== 0x04034b50)
			throw new ZipError("Повреждён файл в архиве");
		return (
			entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28)
		);
	} finally {
		await file.close();
	}
}

function checkMethod(entry: ZipEntry) {
	if (entry.method !== 0 && entry.method !== 8)
		throw new ZipError(`Неподдерживаемое сжатие файла ${entry.name}`);
}

/** A small entry (content.xml) read into memory, at most `max` bytes. */
export async function readEntry(path: string, entry: ZipEntry, max: number) {
	checkMethod(entry);
	if (entry.size > max)
		throw new ZipError(`Файл ${entry.name} слишком большой`);
	if (entry.compressed > max * 2 + 1024)
		throw new ZipError(`Файл ${entry.name} слишком большой`);
	const start = await dataStart(path, entry);
	const file = await open(path, "r");
	let data: Buffer;
	try {
		data = await readAt(file, start, entry.compressed);
	} finally {
		await file.close();
	}
	if (data.length !== entry.compressed) throw new ZipError("Архив обрезан");
	let out: Buffer;
	try {
		out =
			entry.method === 0
				? data
				: inflateRawSync(data, { maxOutputLength: Math.max(1, entry.size) });
	} catch {
		throw new ZipError(`Не удалось распаковать ${entry.name}`);
	}
	if (out.length !== entry.size || crc32(out) >>> 0 !== entry.crc)
		throw new ZipError(`Повреждён файл ${entry.name}`);
	return out;
}

/** Streams one entry into `write`, hashing it; the inflated size may not exceed the directory's. */
export async function streamEntry(
	path: string,
	entry: ZipEntry,
	max: number,
	write: (chunk: Buffer) => void | Promise<void>,
) {
	checkMethod(entry);
	if (entry.size > max)
		throw new ZipError(`Файл ${entry.name} слишком большой`);
	const start = await dataStart(path, entry);
	const hash = createHash("sha256");
	let crc = 0;
	let bytes = 0;
	const source =
		entry.compressed > 0
			? createReadStream(path, {
					start,
					end: start + entry.compressed - 1,
					highWaterMark: 256 * 1024,
				})
			: undefined;
	const chunks: AsyncIterable<Buffer> =
		source === undefined
			? (async function* () {})()
			: entry.method === 0
				? source
				: source.pipe(createInflateRaw());
	try {
		for await (const piece of chunks) {
			const chunk = piece as Buffer;
			bytes += chunk.length;
			if (bytes > entry.size)
				throw new ZipError(`Файл ${entry.name} больше заявленного`);
			hash.update(chunk);
			crc = crc32(chunk, crc);
			await write(chunk);
		}
	} catch (error) {
		source?.destroy();
		if (error instanceof ZipError) throw error;
		throw new ZipError(`Не удалось распаковать ${entry.name}`);
	}
	if (bytes !== entry.size || crc >>> 0 !== entry.crc)
		throw new ZipError(`Повреждён файл ${entry.name}`);
	return { sha256: hash.digest("hex"), bytes };
}
