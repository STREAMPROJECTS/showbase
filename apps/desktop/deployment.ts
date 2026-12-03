import { createHash } from "node:crypto";

const production = {
	site: "https://showbase-swart.vercel.app",
	relay: "wss://showbase-relay.showbase-streamprojects.workers.dev",
	scope: "",
};

function trustedOrigin(input: string, protocol: string) {
	const url = new URL(input);
	if (
		url.protocol !== protocol ||
		url.origin !== input ||
		!/^([a-z0-9.-]+|\[[a-f0-9:]+\])$/.test(url.hostname)
	)
		throw Error(
			"Preview requires a canonical HTTPS site and WSS relay origin without path, credentials or query.",
		);
	return url.origin;
}

// These arguments belong to the trusted builder. The installed Host never reads them.
export function desktopDeployment(args: string[]) {
	if (!args.length) return production;
	if (args.length === 1 && args[0] === "--local-lotomal") {
		return {
			site: "http://127.0.0.1:4386",
			relay: "ws://127.0.0.1:4317",
			scope: "lotomal-lab",
		};
	}
	const field = args[0] === "--lotomal-field";
	if (
		args.length !== 3 ||
		(!field && args[0] !== "--preview") ||
		!args[1] ||
		!args[2]
	)
		throw Error(
			"Expected --preview or --lotomal-field with HTTPS site and WSS relay origins",
		);
	const site = trustedOrigin(args[1], "https:");
	const relay = trustedOrigin(args[2], "wss:");
	if (
		(site === production.site || relay === production.relay) &&
		!(field && site === production.site && relay === production.relay)
	)
		throw Error("Preview needs its own site and relay.");
	const id = createHash("sha256")
		.update(site + "\n" + relay)
		.digest("hex")
		.slice(0, 12);
	return { site, relay, scope: (field ? "lotomal-field-" : "preview-") + id };
}

export function isLotomalFieldBuild(build: {
	scope?: unknown;
	site?: unknown;
	relay?: unknown;
}) {
	if (
		typeof build.scope !== "string" ||
		!build.scope.startsWith("lotomal-field-") ||
		typeof build.site !== "string" ||
		typeof build.relay !== "string"
	)
		return false;
	return (
		desktopDeployment(["--lotomal-field", build.site, build.relay]).scope ===
		build.scope
	);
}
