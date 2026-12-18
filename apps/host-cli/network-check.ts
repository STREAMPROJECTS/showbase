// What kind of network the organizer's computer is in, learned the way a direct room learns its address:
// one socket asks the same STUN server on two ports. Only the kind leaves this function, never an address.
import { createSocket } from "node:dgram";
import { randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";

/**
 * - open: the router keeps one public port for everybody, so players can reach this computer;
 * - strict: a new public port for every destination (a phone hotspot, an office, many VPNs);
 * - blocked: no answer over UDP at all;
 * - unknown: only one of the two answers arrived, so the kind cannot be told.
 */
export type NetworkKind = "open" | "strict" | "blocked" | "unknown";
const COOKIE = 0x2112a442;

export function bindingRequest(id: Buffer) {
	const request = Buffer.alloc(20);
	request.writeUInt16BE(1, 0);
	request.writeUInt32BE(COOKIE, 4);
	id.copy(request, 8);
	return request;
}
/** The public port in a STUN answer to this request, or undefined for anything else. */
export function mappedPort(message: Buffer, id: Buffer) {
	if (message.length < 20 || message.readUInt16BE(0) !== 0x0101 || !message.subarray(8, 20).equals(id)) return undefined;
	const end = Math.min(message.length, 20 + message.readUInt16BE(2));
	for (let at = 20; at + 8 <= end; ) {
		const type = message.readUInt16BE(at);
		if (type === 0x0020) return message.readUInt16BE(at + 6) ^ (COOKIE >>> 16);
		if (type === 0x0001) return message.readUInt16BE(at + 6);
		at += 4 + ((message.readUInt16BE(at + 2) + 3) & ~3);
	}
	return undefined;
}
export async function networkKind(host: string, ports: readonly [number, number] = [3478, 53], patience = 2500): Promise<NetworkKind> {
	let address: string;
	try {
		address = (await lookup(host, { family: 4 })).address;
	} catch {
		return "unknown";
	}
	const socket = createSocket("udp4");
	try {
		await new Promise<void>((ready, failed) => {
			socket.once("error", failed);
			socket.bind(0, ready);
		});
		const ask = (port: number) =>
			new Promise<number | undefined>((done) => {
				const id = randomBytes(12);
				const request = bindingRequest(id);
				const send = () => socket.send(request, port, address, () => {});
				const finish = (result?: number) => {
					clearTimeout(end);
					clearInterval(again);
					socket.off("message", hear);
					done(result);
				};
				const hear = (message: Buffer) => {
					const mapped = mappedPort(message, id);
					if (mapped !== undefined) finish(mapped);
				};
				const end = setTimeout(finish, patience);
				// A single lost packet must not look like a closed network.
				const again = setInterval(send, 600);
				socket.on("message", hear);
				send();
			});
		const [first, second] = await Promise.all(ports.map(ask));
		if (first === undefined && second === undefined) return "blocked";
		if (first === undefined || second === undefined) return "unknown";
		return first === second ? "open" : "strict";
	} catch {
		return "blocked";
	} finally {
		socket.close();
	}
}
