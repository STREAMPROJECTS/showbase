import {
	createCipheriv,
	createDecipheriv,
	createHash,
	randomBytes,
} from "node:crypto";
import { z } from "zod";
import { PlatformError } from "./contracts.js";

export const nonce = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const port = z.number().int().min(1024).max(65535);
const desktop = z.object({ state: nonce, challenge: nonce, port });
// A site route, or exactly the player page of one room on this site (gamePages in apps/store/main.ts).
const siteRoute = /^#[a-z0-9./-]{1,80}$/i;
export const gameRoute = /^\/(?:lotomal|quiz|wheel)\/\?room=[A-F0-9]{8}$/;
const attempt = z.object({
	exp: z.number(),
	route: z
		.string()
		.refine((route) => siteRoute.test(route) || gameRoute.test(route)),
	verifier: nonce,
	desktop: desktop.optional(),
	owner: z.uuid().optional(),
});
const ticket = z.object({
	exp: z.number(),
	state: nonce,
	challenge: nonce,
	code: z.uuid(),
});
export const exchangeInput = z.strictObject({
	code: z.string().min(60).max(2048),
	verifier: nonce,
	state: nonce,
});
export const pkceChallenge = (verifier: string) =>
	createHash("sha256").update(verifier).digest("base64url");
const invalid = () =>
	new PlatformError(
		400,
		"Срок попытки входа истёк или она открыта на другом устройстве.",
	);
export class TwitchFlow {
	private readonly key: Buffer;
	constructor(
		private readonly origin: string,
		secret: string,
	) {
		if (!/^[A-Za-z0-9_-]{43,128}$/.test(secret))
			throw Error("Invalid Twitch flow secret");
		this.key = createHash("sha256").update(secret).digest();
	}
	seal(purpose: string, value: unknown) {
		const iv = randomBytes(12);
		const cipher = createCipheriv("aes-256-gcm", this.key, iv);
		cipher.setAAD(Buffer.from(this.origin + "/" + purpose));
		const data = Buffer.concat([
			cipher.update(JSON.stringify(value), "utf8"),
			cipher.final(),
		]);
		return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64url");
	}
	open<T>(purpose: string, encrypted: string, schema: z.ZodType<T>): T {
		try {
			if (encrypted.length > 4096) throw Error();
			const bytes = Buffer.from(encrypted, "base64url");
			const decipher = createDecipheriv(
				"aes-256-gcm",
				this.key,
				bytes.subarray(0, 12),
			);
			decipher.setAAD(Buffer.from(this.origin + "/" + purpose));
			decipher.setAuthTag(bytes.subarray(12, 28));
			return schema.parse(
				JSON.parse(
					Buffer.concat([
						decipher.update(bytes.subarray(28)),
						decipher.final(),
					]).toString("utf8"),
				),
			);
		} catch {
			throw invalid();
		}
	}
	begin(params: URLSearchParams, owner?: string) {
		const native = ["port", "state", "challenge"].some((k) => params.has(k));
		const device = native
			? desktop.safeParse({
					state: params.get("state"),
					challenge: params.get("challenge"),
					port: Number(params.get("port")),
				})
			: null;
		if (device && (!device.success || owner)) throw invalid();
		const requested = (params.get("returnTo") ?? "#home").replace(/^\/#/, "#");
		const data = {
			verifier: randomBytes(32).toString("base64url"),
			exp: Date.now() + 300000,
			route:
				siteRoute.test(requested) || gameRoute.test(requested)
					? requested
					: "#home",
			...(device?.success ? { desktop: device.data } : {}),
			...(owner ? { owner } : {}),
		};
		return { cookie: this.seal("attempt", data), data };
	}
	read(cookie: string) {
		const flow = this.open("attempt", cookie, attempt);
		if (flow.exp <= Date.now()) throw invalid();
		return flow;
	}
	authorizeParams(flow: z.infer<typeof attempt>) {
		return new URLSearchParams({
			provider: "twitch",
			redirect_to: new URL("/api/twitch/callback", this.origin).href,
			code_challenge: flow.desktop?.challenge ?? pkceChallenge(flow.verifier),
			code_challenge_method: "s256",
		});
	}
	callbackToHost(device: z.infer<typeof desktop>, code: string) {
		if (!z.uuid().safeParse(code).success) throw invalid();
		const url = new URL(`http://127.0.0.1:${device.port}/callback`);
		url.searchParams.set("state", device.state);
		url.searchParams.set(
			"code",
			this.seal("native-exchange", {
				exp: Date.now() + 60000,
				code,
				state: device.state,
				challenge: device.challenge,
			}),
		);
		return url.href;
	}
	redeem(input: z.infer<typeof exchangeInput>) {
		const data = this.open("native-exchange", input.code, ticket);
		if (
			data.exp <= Date.now() ||
			data.state !== input.state ||
			pkceChallenge(input.verifier) !== data.challenge
		)
			throw invalid();
		return data.code;
	}
}
