// How every guest of the room is connected, for the organizer's lobby: whether the line is up, how fast it is,
// and why somebody could not get in. Addresses and session descriptions never come here.
export type Path = "direct" | "turn" | "relay";
/**
 * Why a direct connection did not open:
 * - silent: the player's browser never answered the offer (the page was closed, or it has no WebRTC);
 * - player: the player's network shows no way in from outside (UDP is blocked, often by an office or a VPN);
 * - host: the same on the organizer's side;
 * - network: both sides are visible, but their routers do not let each other in;
 * - full: no free place.
 */
export type Reason = "silent" | "player" | "host" | "network" | "full";
export interface Guest {
	id: string;
	name: string;
	role: string;
}
export interface Line {
	path?: Path;
	/** Round trip in milliseconds, once measured. */
	rtt?: number;
	/** How many times the line broke in this lobby. */
	drops: number;
}
export interface Waiting extends Guest {
	state: "connecting" | "lost" | "failed";
	reason?: Reason;
	drops: number;
	/** Whole minutes since this state began. */
	minutes: number;
}
interface Entry extends Guest {
	state: "connecting" | "online" | "lost" | "failed";
	path?: Path;
	measure?: (() => number | undefined) | undefined;
	reason?: Reason | undefined;
	drops: number;
	at: number;
}
const keep = 15 * 60 * 1000;
const shown = 50;
const remembered = 2000;

export class Connections {
	private entries = new Map<string, Entry>();
	private readonly now: () => number;
	constructor(now: () => number = Date.now) {
		this.now = now;
	}
	private set(guest: Guest, change: Partial<Entry> & Pick<Entry, "state">) {
		const { id, name, role } = guest;
		const drops = this.entries.get(id)?.drops ?? 0;
		this.entries.delete(id);
		if (this.entries.size >= remembered)
			for (const [old, entry] of this.entries)
				if (entry.state !== "online") {
					this.entries.delete(old);
					break;
				}
		this.entries.set(id, { id, name, role, drops, at: this.now(), ...change });
	}
	trying(guest: Guest) {
		// A second attempt of somebody who is still connected (a reloaded page) changes nothing until it succeeds.
		if (this.entries.get(guest.id)?.state !== "online") this.set(guest, { state: "connecting" });
	}
	online(guest: Guest, path: Path, measure?: () => number | undefined) {
		this.set(guest, { state: "online", path, measure });
	}
	failed(guest: Guest, reason: Reason) {
		if (this.entries.get(guest.id)?.state !== "online") this.set(guest, { state: "failed", reason });
	}
	lost(id: string) {
		const entry = this.entries.get(id);
		if (entry?.state === "online") this.set(entry, { state: "lost", drops: entry.drops + 1 });
		else if (entry?.state === "connecting") this.entries.delete(id);
	}
	forget(id: string) {
		this.entries.delete(id);
	}
	line(id: string): Line | undefined {
		const entry = this.entries.get(id);
		if (entry?.state !== "online") return undefined;
		const rtt = entry.measure?.();
		return {
			drops: entry.drops,
			...(entry.path ? { path: entry.path } : {}),
			// Tens are enough to tell a good line from a bad one, and the list does not flicker.
			...(rtt === undefined ? {} : { rtt: Math.max(10, Math.round(rtt / 10) * 10) }),
		};
	}
	/** Guests who are not in the room now, the latest first. */
	waiting(): Waiting[] {
		const now = this.now();
		const rows: (Waiting & { at: number })[] = [];
		for (const [id, { name, role, state, reason, drops, at }] of this.entries) {
			if (state === "online") continue;
			if (now - at > keep) {
				this.entries.delete(id);
				continue;
			}
			rows.push({ id, name, role, state, drops, at, minutes: Math.floor((now - at) / 60000), ...(reason ? { reason } : {}) });
		}
		return rows.sort((a, b) => b.at - a.at).slice(0, shown).map(({ at: _, ...row }) => row);
	}
}

const privateV4 = /^(?:10\.|127\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/;
/** Whether a session description offers any address the other side could reach over the internet. */
export function reachable(sdp: string) {
	for (const [, address = "", type] of sdp.matchAll(/^a=candidate:\S+ \d+ udp \d+ (\S+) \d+ typ (\w+)/gim)) {
		if (type === "srflx" || type === "relay") return true;
		if (type !== "host" || address.endsWith(".local")) continue;
		if (address.includes(":") ? /^[23]/.test(address) : !privateV4.test(address)) return true;
	}
	return false;
}
