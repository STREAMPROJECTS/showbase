// What every trusted room app needs to talk to its pages. It ships with the Host, next to the module folders.
import { randomBytes } from "node:crypto";

// The relay accepts host frames up to 16 KiB; larger bodies travel in parts.
const frameBytes = 15000;
export function parts(body: Record<string, unknown>): Record<string, unknown>[] {
	const whole = JSON.stringify(body);
	if (Buffer.byteLength(whole) <= frameBytes) return [body];
	const id = randomBytes(12).toString("hex");
	const pieces: string[] = [];
	for (let at = 0; at < whole.length; ) {
		let size = Math.min(6000, whole.length - at);
		for (;;) {
			// Never split a surrogate pair between two parts.
			if (size > 1 && /[\uD800-\uDBFF]/.test(whole[at + size - 1] as string)) size--;
			if (Buffer.byteLength(JSON.stringify(whole.slice(at, at + size))) <= frameBytes - 200) break;
			size = Math.max(1, Math.floor(size / 2));
		}
		pieces.push(whole.slice(at, at + size));
		at += size;
	}
	return pieces.map((s, i) => ({ v: 1, type: "app-part", id, i, n: pieces.length, s }));
}

/** A profile picture the pages may show: the Twitch avatar or one uploaded to the Showbase site of this room. */
export function pictureAddress(value: unknown, site: string): string | undefined {
	if (typeof value !== "string" || !value || value.length > 300) return undefined;
	if (/^https:\/\/static-cdn\.jtvnw\.net\/[\w./-]+$/.test(value)) return value;
	if (site && value.startsWith(`${site}/api/avatar?u=`) && /^\/api\/avatar\?u=[0-9a-f-]{36}&v=[1-9][0-9]{0,8}$/.test(value.slice(site.length)))
		return value;
	return undefined;
}
