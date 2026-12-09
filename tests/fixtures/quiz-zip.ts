// A minimal ZIP writer for quiz pack tests: stored or deflated entries, with optional lies in the
// directory (declared size) to build broken and hostile archives.
import { crc32, deflateRawSync } from "node:zlib";

export interface ZipItem {
	name: string;
	data: Buffer | string;
	/** Store without compression. */
	store?: boolean;
	/** Declared uncompressed size, when it should differ from the real one. */
	size?: number;
	/** General purpose flags; 0x800 (UTF-8 names) by default. */
	flags?: number;
}

export function zip(items: readonly ZipItem[]): Buffer {
	const locals: Buffer[] = [];
	const central: Buffer[] = [];
	let offset = 0;
	for (const item of items) {
		const data =
			typeof item.data === "string"
				? Buffer.from(item.data, "utf8")
				: item.data;
		const method = item.store ? 0 : 8;
		const body = method ? deflateRawSync(data) : data;
		const name = Buffer.from(item.name, item.flags === 0 ? "latin1" : "utf8");
		const flags = item.flags ?? 0x800;
		const crc = crc32(data) >>> 0;
		const size = item.size ?? data.length;
		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4);
		local.writeUInt16LE(flags, 6);
		local.writeUInt16LE(method, 8);
		local.writeUInt32LE(crc, 14);
		local.writeUInt32LE(body.length, 18);
		local.writeUInt32LE(size, 22);
		local.writeUInt16LE(name.length, 26);
		const head = Buffer.alloc(46);
		head.writeUInt32LE(0x02014b50, 0);
		head.writeUInt16LE(20, 4);
		head.writeUInt16LE(20, 6);
		head.writeUInt16LE(flags, 8);
		head.writeUInt16LE(method, 10);
		head.writeUInt32LE(crc, 16);
		head.writeUInt32LE(body.length, 20);
		head.writeUInt32LE(size, 24);
		head.writeUInt16LE(name.length, 28);
		head.writeUInt32LE(offset, 42);
		locals.push(local, name, body);
		central.push(head, name);
		offset += 30 + name.length + body.length;
	}
	const directory = Buffer.concat(central);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(items.length, 8);
	end.writeUInt16LE(items.length, 10);
	end.writeUInt32LE(directory.length, 12);
	end.writeUInt32LE(offset, 16);
	return Buffer.concat([...locals, directory, end]);
}
