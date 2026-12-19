// Lobbies that are over. A stopped lobby is never opened again, so its folder only takes space and keeps the
// people's names and seats longer than anybody needs them. The results stay in the organizer's journal.
import { existsSync, lstatSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { keep, readJournal, roomResults } from "./results.mjs";

const day = 24 * 60 * 60 * 1000;
/** A lobby older than this goes by itself when Showbase starts. */
export const keepDays = 30;
/** Made by a rehearsal: goes at once, results and all. */
export const rehearsalMark = "rehearsal";

function weigh(dir) {
	let bytes = 0, at = 0;
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory() && !entry.isSymbolicLink()) {
			const inner = weigh(path);
			bytes += inner.bytes;
			at = Math.max(at, inner.at);
		} else if (entry.isFile()) {
			const info = statSync(path);
			bytes += info.size;
			at = Math.max(at, info.mtimeMs);
		}
	}
	return { bytes, at };
}
export function pastRooms(root, active) {
	const rooms = join(root, "rooms");
	if (!existsSync(rooms)) return [];
	return readdirSync(rooms, { withFileTypes: true }).flatMap((entry) => {
		// Only folders this program names: anything else there is not ours to count or to delete.
		if (!entry.isDirectory() || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(entry.name) || entry.name === active) return [];
		const dir = join(rooms, entry.name);
		try {
			if (lstatSync(dir).isSymbolicLink()) return [];
			return [{ id: entry.name, ...weigh(dir), rehearsal: existsSync(join(dir, rehearsalMark)) }];
		} catch {
			return [];
		}
	});
}
/**
 * Removes closed lobbies last used before `before` (and every rehearsal). The results of a lobby go to the journal
 * first; a lobby whose results cannot be read or kept stays where it is.
 */
export function clearRooms(root, { active, before = Date.now() - keepDays * day } = {}) {
	const known = new Set(readJournal(root).map((row) => row.room));
	let removed = 0, bytes = 0, left = 0;
	for (const room of pastRooms(root, active)) {
		if (!room.rehearsal && room.at >= before) continue;
		const dir = join(root, "rooms", room.id);
		try {
			if (!room.rehearsal && !known.has(room.id))
				for (const row of roomResults(dir, room.id)) keep(root, { at: Math.round(room.at), ...row });
			rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
			removed++;
			bytes += room.bytes;
		} catch {
			left++;
		}
	}
	return { removed, bytes, left };
}
