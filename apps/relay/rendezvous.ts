import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { signal } from "../../packages/protocol/index.js";
import { SupabaseBroadcast, type AnswerSlot } from "./supabase-broadcast.js";

interface Negotiation {
	alive: () => boolean;
	deliver: (answer: string) => void;
	slot?: AnswerSlot;
	submitted?: string;
	expires: number;
	received: boolean;
	published: boolean;
	reading: boolean;
	timer: NodeJS.Timeout;
}
export class Rendezvous {
	private pending = new Map<string, Negotiation>();
	constructor(
		private origin: string,
		private host: string,
		private broadcast?: SupabaseBroadcast,
	) {}
	private release(token: string) {
		const entry = this.pending.get(token);
		if (!entry) return;
		this.pending.delete(token);
		clearTimeout(entry.timer);
		entry.slot?.close();
	}
	// Allocate only after the trusted Host emitted an authorized offer. Slots live
	// under the same browser socket and Host generation as the existing WSS grant.
	async issue(
		alive: () => boolean,
		deliver: (answer: string) => void,
	): Promise<string | undefined> {
		if (!alive() || this.pending.size >= 16) return undefined;
		const ticket = randomBytes(32).toString("hex");
		const entry: Negotiation = {
			alive,
			deliver,
			received: false,
			published: false,
			reading: false,
			expires: Date.now() + 10000,
			timer: setTimeout(() => this.release(ticket), 10000),
		};
		this.pending.set(ticket, entry);
		try {
			if (this.broadcast) {
				const slot = await this.broadcast.open((answer) => {
					// Provider messages alone cannot authorize or substitute an SDP.
					if (
						!entry.received &&
						entry.expires > Date.now() &&
						this.pending.get(ticket) === entry &&
						entry.submitted === answer &&
						alive()
					) {
						entry.received = true;
						deliver(answer);
						if (entry.published) this.release(ticket);
					}
				});
				if (!this.pending.has(ticket)) {
					slot.close();
					return undefined;
				}
				entry.slot = slot;
			}
			if (!alive()) {
				this.release(ticket);
				return undefined;
			}
			return ticket;
		} catch {
			this.release(ticket);
			return undefined;
		}
	}
	async handle(req: IncomingMessage, res: ServerResponse) {
		const end = (n: number) => res.writeHead(n).end();
		res.setHeader("Cache-Control", "no-store");
		if (req.headers.host !== this.host || req.headers.origin !== this.origin) {
			end(403);
			return;
		}
		res.setHeader("Access-Control-Allow-Origin", this.origin);
		res.setHeader("Vary", "Origin");
		if (req.method === "OPTIONS") {
			res.setHeader("Access-Control-Allow-Methods", "POST");
			res.setHeader(
				"Access-Control-Allow-Headers",
				"authorization, content-type",
			);
			end(204);
			return;
		}
		if (
			req.method !== "POST" ||
			req.headers["content-type"] !== "application/json"
		) {
			end(400);
			return;
		}
		const ticket = /^Bearer ([0-9a-f]{64})$/.exec(
			req.headers.authorization ?? "",
		)?.[1];
		const entry = ticket ? this.pending.get(ticket) : undefined;
		if (
			!ticket ||
			!entry ||
			entry.reading ||
			entry.submitted !== undefined ||
			!entry.alive() ||
			entry.expires <= Date.now()
		) {
			end(403);
			return;
		}
		entry.reading = true;
		try {
			const chunks: Buffer[] = [];
			let bytes = 0;
			for await (const part of req) {
				const b = Buffer.from(part);
				bytes += b.length;
				if (bytes > 16384) {
					end(413);
					return;
				}
				chunks.push(b);
			}
			const parsed = signal.safeParse(
				JSON.parse(Buffer.concat(chunks).toString("utf8")),
			);
			if (
				!parsed.success ||
				!parsed.data.answer ||
				!/^v=0\r?\n/.test(parsed.data.answer) ||
				!/^m=application /m.test(parsed.data.answer) ||
				/^m=(?!application )/m.test(parsed.data.answer) ||
				Buffer.byteLength(parsed.data.answer) > 12000
			) {
				end(400);
				return;
			}
			if (
				this.pending.get(ticket) !== entry ||
				entry.submitted !== undefined ||
				!entry.alive() ||
				entry.expires <= Date.now()
			) {
				end(403);
				return;
			}
			const answer = parsed.data.answer;
			entry.submitted = answer;
			if (entry.slot) await entry.slot.publish(answer);
			else {
				entry.deliver(answer);
				entry.received = true;
			}
			entry.published = true;
			// A successful publish acknowledges gateway acceptance only. The peer's
			// Data Channel open + initial snapshot confirm actual delivery and play.
			end(202);
		} catch {
			end(entry.submitted === undefined ? 400 : 503);
		} finally {
			entry.reading = false;
			if (entry.received) this.release(ticket);
		}
	}
}
export function configuredRendezvous(origin: string, host: string) {
	const mode = process.env.SHOWBASE_SIGNALING ?? "wss";
	if (mode === "wss") return undefined;
	if (mode === "https") return new Rendezvous(origin, host);
	if (mode !== "supabase") throw Error("Invalid SHOWBASE_SIGNALING");
	return new Rendezvous(
		origin,
		host,
		new SupabaseBroadcast(
			process.env.SHOWBASE_SIGNAL_SUPABASE_ORIGIN ?? "",
			process.env.SHOWBASE_SIGNAL_PUBLISHABLE_KEY ?? "",
			process.env.SHOWBASE_SIGNAL_ACCESS_TOKEN ?? "",
		),
	);
}
