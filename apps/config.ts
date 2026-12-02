import { resolve, join } from "node:path";
export const port = Number(process.env.SHOWBASE_PORT ?? 4317);
if (!Number.isInteger(port) || port < 1 || port > 65535)
	throw Error("Invalid SHOWBASE_PORT");
export const data = resolve(process.env.SHOWBASE_DATA ?? ".showbase");
export const registry = join(
	resolve(process.env.SHOWBASE_REGISTRY_DIR ?? data),
	"devices.sqlite",
);
function endpoint(value: string, secure: string, local: string) {
	const url = new URL(value);
	if (
		url.username ||
		url.password ||
		url.pathname !== "/" ||
		url.search ||
		url.hash ||
		!(
			url.protocol === secure ||
			(url.protocol === local && url.hostname === "127.0.0.1")
		)
	)
		throw Error("Invalid Showbase origin");
	return url.origin;
}
export const origin = endpoint(
	process.env.SHOWBASE_WEB_ORIGIN ?? `http://127.0.0.1:${port}`,
	"https:",
	"http:",
);
export const relayOrigin = endpoint(
	process.env.SHOWBASE_RELAY_ORIGIN ?? `ws://127.0.0.1:${port}`,
	"wss:",
	"ws:",
);
if (origin.startsWith("https:") && !relayOrigin.startsWith("wss:"))
	throw Error("HTTPS site requires WSS relay");
