// The name server of the isolated stands: it knows the site's one name and nothing else.
// Chrome looks a STUN server's name up by itself, separately for IPv4 and IPv6, and does not read the hosts file for that.
import { createSocket } from "node:dgram";

function bytes6(address) {
	const [left, right = []] = address.split("::").map((part) => (part ? part.split(":") : []));
	const words = [...left, ...Array(8 - left.length - right.length).fill("0"), ...right].map((word) => Number.parseInt(word, 16));
	return Buffer.from(words.flatMap((word) => [word >> 8, word & 255]));
}
const pack = (address) => (address.includes(":") ? bytes6(address) : Buffer.from(address.split(".").map(Number)));
export function reply(query, name, addresses) {
	if (query.length < 17 || query.readUInt16BE(4) !== 1) return undefined;
	const labels = [];
	let at = 12;
	for (let length = query[at]; length; length = query[at]) {
		if (length > 63 || at + length + 1 >= query.length) return undefined;
		labels.push(query.toString("latin1", at + 1, at + 1 + length));
		at += length + 1;
	}
	if (at + 5 > query.length) return undefined;
	const type = query.readUInt16BE(at + 1);
	const known = labels.join(".").toLowerCase() === name;
	const found = known ? addresses.filter((address) => type === (address.includes(":") ? 28 : 1)).map(pack) : [];
	const head = Buffer.alloc(12);
	query.copy(head, 0, 0, 2);
	// An answer with authority: the name without such an address is «no data», any other name does not exist.
	head.writeUInt16BE(0x8580 | (known ? 0 : 3), 2);
	head.writeUInt16BE(1, 4);
	head.writeUInt16BE(found.length, 6);
	return Buffer.concat([
		head,
		query.subarray(12, at + 5),
		...found.map((address) => {
			const record = Buffer.alloc(12);
			record.writeUInt16BE(0xc00c, 0);
			record.writeUInt16BE(type, 2);
			record.writeUInt16BE(1, 4);
			record.writeUInt32BE(60, 6);
			record.writeUInt16BE(address.length, 10);
			return Buffer.concat([record, address]);
		}),
	]);
}
export function dnsServer(at, name, addresses, port = 53) {
	const socket = createSocket("udp4");
	socket.on("message", (message, peer) => {
		const answer = reply(message, name, addresses);
		if (answer) socket.send(answer, peer.port, peer.address);
	});
	return new Promise((ready, failed) => {
		socket.once("error", failed);
		socket.bind(port, at, () => ready(socket));
	});
}
