import type { Role } from "../../packages/protocol/index.js";
import { ru } from "./strings.js";

export type Snapshot = {
	v: 1;
	type: "snapshot";
	room: string;
	revision: number;
	role: Role;
	name: string;
	game: string;
	gameVersion: string;
	view: Record<string, unknown>;
};
type Reply =
	| Snapshot
	| { type: "grant"; token: string }
	| { type: "pong"; id: string }
	| { type: "ack"; id: string; revision: number }
	| { type: "reject"; id?: string; code: string };
const record = (x: unknown): x is Record<string, unknown> =>
	typeof x === "object" && x !== null && !Array.isArray(x);
const revision = (x: unknown): x is number =>
	typeof x === "number" && Number.isSafeInteger(x) && x >= 0;
export function readReply(text: string, baseline?: Snapshot): Reply {
	return decodeReply(JSON.parse(text), baseline);
}
export function decodeReply(m: unknown, baseline?: Snapshot): Reply {
	if (!record(m) || m.v !== 1) throw Error("VERSION_MISMATCH");
	switch (m.type) {
		case "delta": {
			if (
				!baseline ||
				m.room !== baseline.room ||
				m.base !== baseline.revision ||
				m.revision !== baseline.revision + 1
			)
				throw Error("RESYNC");
			if (
				!record(m.set) ||
				!Array.isArray(m.unset) ||
				!m.unset.every((k) => typeof k === "string")
			)
				break;
			const view = { ...baseline.view, ...m.set };
			for (const k of m.unset) delete view[k];
			return { ...baseline, revision: baseline.revision + 1, view };
		}
		case "grant":
			if (typeof m.token === "string" && /^[a-f0-9]{64}$/.test(m.token))
				return { type: m.type, token: m.token };
			break;
		case "pong":
			if (typeof m.id === "string") return { type: m.type, id: m.id };
			break;
		case "ack":
			if (typeof m.id === "string" && revision(m.revision))
				return { type: m.type, id: m.id, revision: m.revision };
			break;
		case "reject":
			if (
				typeof m.code === "string" &&
				(m.id === undefined || typeof m.id === "string")
			)
				return {
					type: m.type,
					code: m.code,
					...(m.id === undefined ? {} : { id: m.id }),
				};
			break;
		case "snapshot":
			if (
				typeof m.room === "string" &&
				revision(m.revision) &&
				typeof m.role === "string" &&
				Object.hasOwn(ru.roles, m.role) &&
				typeof m.name === "string" &&
				typeof m.game === "string" &&
				typeof m.gameVersion === "string" &&
				record(m.view)
			)
				return {
					v: 1,
					type: m.type,
					room: m.room,
					revision: m.revision,
					role: m.role as Role,
					name: m.name,
					game: m.game,
					gameVersion: m.gameVersion,
					view: m.view,
				};
	}
	throw Error("INVALID_PAYLOAD");
}
