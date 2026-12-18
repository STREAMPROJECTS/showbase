// The public side of a stand: HTTPS/WSS in front of the relay, and the STUN server.
// node tests/field/edge.mjs <certificate> <key> <relay port> <address> [<address>…]
import { readFileSync } from "node:fs";
import { connect } from "node:net";
import { createServer } from "node:tls";
import { stunServer } from "./stun.mjs";

const [cert, key, port, ...addresses] = process.argv.slice(2);
for (const address of addresses) {
	const server = createServer({ cert: readFileSync(cert), key: readFileSync(key) }, (client) => {
		const upstream = connect(Number(port), "127.0.0.1");
		client.on("error", () => upstream.destroy());
		upstream.on("error", () => client.destroy());
		client.pipe(upstream).pipe(client);
	});
	await new Promise((ready) => server.listen(443, address, ready));
	await stunServer(address, 3478);
}
console.log(JSON.stringify({ event: "edge_ready" }));
