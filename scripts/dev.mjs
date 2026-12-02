import "./setup.mjs";
import { spawn } from "node:child_process";
const start = (entry, stdin) =>
	spawn(process.execPath, [entry], {
		stdio: [stdin, "inherit", "inherit"],
		windowsHide: true,
	});
let stopping = false,
	relay,
	timer,
	attempt = 0;
const host = start("dist/apps/host-cli/main.js", "inherit");
function startRelay() {
	const since = Date.now();
	relay = start("dist/apps/relay/main.js", "ignore");
	relay.once("exit", () => {
		if (stopping) return;
		if (Date.now() - since > 10000) attempt = 0;
		const delay = Math.min(5000, 250 * 2 ** Math.min(attempt++, 5));
		console.log(JSON.stringify({ event: "relay_restarting", retryMs: delay }));
		timer = setTimeout(startRelay, delay);
	});
}
function stop(code) {
	if (stopping) return;
	stopping = true;
	clearTimeout(timer);
	relay?.kill();
	host.kill();
	process.exitCode = code;
}
host.once("exit", (code) => stop(code ?? 1));
process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
startRelay();
