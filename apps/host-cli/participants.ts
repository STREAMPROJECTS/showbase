import { update } from "./updates.js";
import type { Room } from "../../packages/host-runtime/index.js";
import type { Actor, RoomApp } from "../../packages/sdk/index.js";
import {
	errorCode,
	reject,
	type Command,
	type PageRequest,
	type Join,
} from "../../packages/protocol/index.js";
export interface Client {
	deliver: (body: unknown) => void;
	drop: (code: string) => void;
}
export class Participants<S, P> {
	private room: Room<S, P>;
	private peers = new Map<
		string,
		{
			actor: Actor<P>;
			page?: { name: string; cursor: number };
			client: Client;
			start: number;
			count: number;
			appStart: number;
			appCount: number;
			previous: ReturnType<Room<S, P>["snapshot"]> | undefined;
		}
	>();
	private sessions = new Map<string, string>();
	private app: RoomApp | undefined;
	constructor(room: Room<S, P>, app?: RoomApp) {
		this.room = room;
		this.app = app;
	}
	guests() {
		return [...this.peers.values()]
			.filter(
				({ actor }) => actor.role === "player" || actor.role === "spectator",
			)
			.map(({ actor: { id, name, role } }) => ({ id, name, role }));
	}
	/** Operators: people the organizer gave a part of the controls to. One who has left can come back, so stays listed. */
	operators() {
		return this.room.operators().map((guest) => ({ ...guest, online: this.sessions.has(guest.id) }));
	}
	/** The organizer's own pages that are open now. */
	screens() {
		const open = { owner: 0, overlay: 0 };
		for (const { actor } of this.peers.values())
			if (actor.role === "owner" || actor.role === "overlay") open[actor.role]++;
		return open;
	}
	connected(id: string) {
		return this.sessions.has(id);
	}
	actorOf(peer: string) {
		return this.peers.get(peer)?.actor;
	}
	kick(id: string) {
		const peer = this.sessions.get(id);
		const entry = peer && this.peers.get(peer);
		const revision = this.room.game.rosterRoles && this.room.revision;
		if (!this.room.removeGuest(id)) return false;
		try {
			this.app?.remove?.(id);
		} catch {
			// The person is out of the room whatever the game's own disk says.
		}
		if (peer && entry) {
			this.peers.delete(peer);
			this.sessions.delete(id);
			this.app?.disconnect(peer);
			entry.client.drop("FORBIDDEN");
		}
		if (revision !== undefined && revision !== this.room.revision)
			this.broadcast();
		return true;
	}
	/** The guest's line changed, e.g. from the server to a direct channel: the same seat, and nothing is sent again. */
	move(peer: string, client: Client) {
		const entry = this.peers.get(peer);
		if (entry) entry.client = client;
	}
	detach(peer: string) {
		this.app?.disconnect(peer);
		const entry = this.peers.get(peer);
		this.peers.delete(peer);
		if (entry && this.sessions.get(entry.actor.id) === peer) {
			this.sessions.delete(entry.actor.id);
			this.room.detach(entry.actor.id);
			if (this.room.game.rosterRoles?.includes(entry.actor.role))
				this.broadcast();
		}
	}
	admit(req: Join, audience: "local" | "relay" = "relay") {
		const revision = this.room.game.rosterRoles && this.room.revision;
		const actor = this.room.attach(req, audience);
		// Signaling may finish without ever opening a data channel.
		if (!this.sessions.has(actor.id)) this.room.detach(actor.id);
		if (revision !== undefined && revision !== this.room.revision)
			this.broadcast();
		return actor;
	}
	private broadcast(except?: string) {
		if (!this.peers.size) return;
		const snapshot = this.room.prepareSnapshots(this.sessions);
		for (const [peer, p] of this.peers) {
			if (peer === except) continue;
			const next = snapshot(p.actor, p.page);
			if (
				p.previous?.revision === next.revision &&
				JSON.stringify(p.previous.view) === JSON.stringify(next.view)
			)
				continue;
			p.client.deliver(p.previous ? update(p.previous, next) : next);
			if (p.previous) p.previous = next;
		}
	}
	attach(
		peer: string,
		req: Join,
		client: Client,
		audience: "local" | "relay" = "relay",
	) {
		try {
			const revision = this.room.game.rosterRoles && this.room.revision;
			const actor = this.room.attach(req, audience);
			const old = this.sessions.get(actor.id);
			if (old && old !== peer) {
				const replaced = this.peers.get(old);
				this.peers.delete(old);
				this.app?.disconnect(old);
				replaced?.client.drop("REPLACED");
			}
			this.sessions.set(actor.id, peer);
			const snapshot = this.room.snapshot(actor, undefined, this.sessions);
			this.peers.set(peer, {
				actor,
				client,
				start: Date.now(),
				count: 0,
				appStart: Date.now(),
				appCount: 0,
				previous: req.delta ? snapshot : undefined,
			});
			client.deliver(snapshot);
			this.app?.connect(
				peer,
				actor as Actor<unknown>,
				(body) => this.peers.get(peer)?.client.deliver(body),
				!peer.startsWith("local/"),
			);
			if (
				(revision !== undefined && this.room.revision !== revision) ||
				(!old && this.room.game.rosterRoles?.includes(actor.role))
			)
				this.broadcast(peer);
		} catch (e) {
			client.drop(errorCode(e));
		}
	}
	dispatch(
		peer: string,
		action: Command | PageRequest | { type: "ping"; id: string },
		client: Client,
	) {
		try {
			const entry = this.peers.get(peer);
			if (!entry) return reject("UNAUTHENTICATED");
			// Page requests and socket frames of a trusted room app; the app keeps its own receipts.
			if (this.app && action.type === "command" && action.kind === "app") {
				if (action.room !== this.room.code) reject("ROOM_NOT_FOUND");
				if (Date.now() - entry.appStart >= 1000) {
					entry.appStart = Date.now();
					entry.appCount = 0;
				}
				if (++entry.appCount > 40) reject("RATE_LIMITED");
				this.app.receive(peer, action.payload);
				return;
			}
			// Twelve a second. A network may hold them back and bring several at once, so three seconds are counted together.
			if (Date.now() - entry.start >= 3000) {
				entry.start = Date.now();
				entry.count = 0;
			}
			if (++entry.count > 36) reject("RATE_LIMITED");
			if (action.type === "ping") {
				client.deliver({ v: 1, type: "pong", id: action.id });
				return;
			}
			if (action.type === "page") {
				if (action.room !== this.room.code) reject("ROOM_NOT_FOUND");
				const page = { name: action.name, cursor: action.cursor };
				const snapshot = this.room.snapshot(entry.actor, page, this.sessions);
				entry.page = page;
				if (entry.previous) entry.previous = snapshot;
				client.deliver(snapshot);
				return;
			}
			const result = this.room.apply(entry.actor, action);
			client.deliver({
				v: 1,
				type: "ack",
				id: action.id,
				revision: result.revision,
			});
			if (result.changed) this.broadcast();
		} catch (e) {
			client.deliver({
				v: 1,
				type: "reject",
				id: action.id,
				code: errorCode(e),
			});
		}
	}
}
