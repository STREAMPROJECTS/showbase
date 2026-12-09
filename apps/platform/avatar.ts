import { PlatformError, avatarMaxBytes, type avatarTypes } from "./contracts.js";

type Kind = (typeof avatarTypes)[number];
const fail = () => {
	throw new PlatformError(400, "Аватар — картинка WebP, JPEG или PNG до 64 КБ и до 1024×1024 точек, без анимации.");
};
// Width and height from the picture's own header; the declared type must match the bytes.
function size(type: Kind, b: Buffer): [number, number] {
	if (type === "image/png") {
		if (b.length < 33 || !b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) || b.toString("latin1", 12, 16) !== "IHDR")
			return fail();
		// An animated PNG carries an acTL chunk before its image data.
		for (let at = 8; at + 8 <= b.length; ) {
			const length = b.readUInt32BE(at);
			const kind = b.toString("latin1", at + 4, at + 8);
			if (kind === "acTL") return fail();
			if (kind === "IDAT" || kind === "IEND") break;
			at += 12 + length;
		}
		return [b.readUInt32BE(16), b.readUInt32BE(20)];
	}
	if (type === "image/jpeg") {
		if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return fail();
		for (let at = 2; at + 9 < b.length; ) {
			if (b[at] !== 0xff) return fail();
			const marker = b[at + 1] ?? 0;
			if (marker === 0xff) {
				at++;
				continue;
			}
			const length = b.readUInt16BE(at + 2);
			// Start of frame: every SOFn except DHT (C4), JPG (C8) and DAC (CC).
			if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
				return [b.readUInt16BE(at + 7), b.readUInt16BE(at + 5)];
			at += 2 + length;
		}
		return fail();
	}
	if (b.length < 30 || b.toString("latin1", 0, 4) !== "RIFF" || b.toString("latin1", 8, 12) !== "WEBP") return fail();
	const chunk = b.toString("latin1", 12, 16);
	if (chunk === "VP8 ") return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
	if (chunk === "VP8L") {
		const bits = b.readUInt32LE(21);
		return [(bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1];
	}
	if (chunk === "VP8X") {
		// The animation flag: an animated WebP is not an avatar.
		if ((b[20] ?? 0) & 0x02) return fail();
		return [b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1];
	}
	return fail();
}
export function checkAvatar(type: Kind, data: string) {
	const bytes = Buffer.from(data, "base64");
	if (!bytes.length || bytes.length > avatarMaxBytes) fail();
	const [width, height] = size(type, bytes);
	if (width < 16 || height < 16 || width > 1024 || height > 1024) fail();
	return { type, bytes };
}
