import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { z } from "zod";

const claims = z.object({
	role: z.literal("authenticated"),
	sub: z.uuid(),
	iat: z.number().int(),
	exp: z.number().int(),
	app_metadata: z.object({ showbase_directory: z.literal("publisher") }),
});
export type LeaseAction = "publish" | "close" | "revoke";
export class DirectoryPublisher {
	private readonly endpoint: URL;
	constructor(
		url: string,
		private readonly key: string,
		private readonly token: () => Promise<string>,
		private readonly call: typeof fetch = fetch,
	) {
		const u = new URL(url);
		if (
			u.href !== `${u.origin}/` ||
			!(
				u.protocol === "https:" ||
				(u.protocol === "http:" && u.hostname === "127.0.0.1")
			) ||
			!key.startsWith("sb_publishable_")
		)
			throw Error("Invalid directory configuration");
		this.endpoint = new URL("/rest/v1/rpc/sb_directory_lease", u);
	}
	async send(
		device: string,
		code: string,
		game: string,
		lease: string,
		event: LeaseAction,
	) {
		const token = (await this.token()).trim();
		if (token.length > 16384) throw Error("Directory credential unavailable");
		const c = claims.parse(
			JSON.parse(
				Buffer.from(token.split(".")[1] ?? "", "base64url").toString(),
			),
		);
		const now = Date.now() / 1000;
		if (
			c.exp <= now ||
			c.iat > now + 30 ||
			c.exp - c.iat > 3600 ||
			c.exp <= c.iat
		)
			throw Error("Directory credential expired");
		const response = await this.call(this.endpoint, {
			method: "POST",
			redirect: "error",
			signal: AbortSignal.timeout(4000),
			headers: {
				apikey: this.key,
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				p_device: device,
				p_code: code,
				p_game: game,
				p_lease: lease,
				p_event: event,
			}),
		});
		await response.body?.cancel();
		if (!response.ok) throw Error("Directory write unavailable");
	}
	open(device: string, code: string, game: string) {
		const id = randomUUID();
		let pending: Promise<void> | undefined,
			closed = false,
			healthy: boolean | undefined;
		const write = async (event: LeaseAction) => {
			try {
				await this.send(device, code, game, id, event);
				if (healthy !== true)
					console.log(JSON.stringify({ event: "directory_online" }));
				healthy = true;
			} catch {
				if (healthy !== false)
					console.log(JSON.stringify({ event: "directory_unavailable" }));
				healthy = false;
			}
		};
		const tick = () => {
			if (!closed && !pending)
				pending = write("publish").finally(() => {
					pending = undefined;
				});
		};
		tick();
		const timer = setInterval(tick, 15000);
		timer.unref();
		return {
			end(revoke = false) {
				if (closed) return;
				closed = true;
				clearInterval(timer);
				void Promise.resolve(pending).then(() =>
					write(revoke ? "revoke" : "close"),
				);
			},
		};
	}
}
export function configuredDirectory() {
	const file = process.env.SHOWBASE_DIRECTORY_JWT_FILE;
	if (!file) return undefined;
	try {
		return new DirectoryPublisher(
			process.env.SHOWBASE_DIRECTORY_URL ?? "",
			process.env.SHOWBASE_DIRECTORY_KEY ?? "",
			() => readFile(file, "utf8"),
		);
	} catch {
		console.error(JSON.stringify({ event: "directory_config_invalid" }));
		return undefined;
	}
}
