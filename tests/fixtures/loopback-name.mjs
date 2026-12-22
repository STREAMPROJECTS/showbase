// Loaded into the programs of a stand (tests/cloudflare.mjs): the server's public kind of name leads to this computer.
import dns from "node:dns";

const ask = dns.lookup;
dns.lookup = (name, options, callback = options) => {
	if (!/^[a-z-]+\.workers\.dev$/.test(name)) return ask(name, options, callback);
	const found = { address: "127.0.0.1", family: 4 };
	process.nextTick(() => (options?.all ? callback(null, [found]) : callback(null, found.address, found.family)));
};
