// Opens Safari in a booted iPhone simulator and waits until it really asks for a page. A cold one takes minutes, and
// Safari's driver gives up on it after one.
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";

const [udid] = process.argv.slice(2);
const server = createServer((_request, response) => response.end("<title>Showbase</title>")).listen(0, "127.0.0.1");
await once(server, "listening");
const asked = once(server, "request").then(() => true);
const started = Date.now();
const spent = () => Math.round((Date.now() - started) / 1000);
for (;;) {
	try {
		execFileSync("xcrun", ["simctl", "openurl", udid, `http://127.0.0.1:${server.address().port}/`], { timeout: 60000, stdio: "inherit" });
	} catch (error) {
		console.log(`${spent()} s: ${error.message.split("\n")[0]}`);
	}
	if (await Promise.race([asked, sleep(45000, false)])) break;
	if (spent() > 600) {
		console.error("Safari did not open a page in ten minutes");
		process.exit(1);
	}
}
console.log(`Safari asked for a page after ${spent()} s`);
process.exit(0);
