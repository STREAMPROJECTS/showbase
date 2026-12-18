// A STUN server for the isolated stands: it answers every binding request with the address it came from.
import { createSocket } from "node:dgram";

const COOKIE = 0x2112a442;
/** The IPv6 address as 16 bytes; only what Node prints for a peer has to be understood. */
function bytes6(address) {
	const [head, tail = ""] = address.split("%")[0].split("::");
	const words = (part) => (part ? part.split(":").map((word) => Number.parseInt(word, 16)) : []);
	const left = words(head);
	const right = words(tail);
	const all = [...left, ...Array(8 - left.length - right.length).fill(0), ...right];
	return Buffer.from(all.flatMap((word) => [word >> 8, word & 255]));
}
export function answer(request, peer) {
	if (request.length < 20 || request.readUInt16BE(0) !== 1 || request.readUInt32BE(4) !== COOKIE) return undefined;
	const address = peer.family === "IPv6" ? bytes6(peer.address) : Buffer.from(peer.address.split(".").map(Number));
	const attribute = Buffer.alloc(8 + address.length);
	attribute.writeUInt16BE(0x0020, 0);
	attribute.writeUInt16BE(4 + address.length, 2);
	attribute.writeUInt8(address.length === 16 ? 2 : 1, 5);
	attribute.writeUInt16BE(peer.port ^ (COOKIE >>> 16), 6);
	for (let i = 0; i < address.length; i++) attribute[8 + i] = address[i] ^ request[4 + i];
	const head = Buffer.alloc(20);
	head.writeUInt16BE(0x0101, 0);
	head.writeUInt16BE(attribute.length, 2);
	request.copy(head, 4, 4, 20);
	return Buffer.concat([head, attribute]);
}
export function stunServer(address, port) {
	const socket = createSocket(address.includes(":") ? { type: "udp6", ipv6Only: true } : "udp4");
	socket.on("message", (message, peer) => {
		const reply = answer(message, peer);
		if (reply) socket.send(reply, peer.port, peer.address);
	});
	return new Promise((ready, failed) => {
		socket.once("error", failed);
		socket.bind(port, address, () => ready(socket));
	});
}
