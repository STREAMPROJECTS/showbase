import { z } from "zod";
import { createHmac, randomUUID } from "node:crypto";
export const policy = z
	.enum(["protected", "direct-only", "prefer-direct"])
	.parse(
		process.env.SHOWBASE_TRANSPORT ??
			(process.env.SHOWBASE_ACCEPT_IP_EXPOSURE === "yes"
				? "direct-only"
				: "protected"),
	);
if (policy !== "protected" && process.env.SHOWBASE_ACCEPT_IP_EXPOSURE !== "yes")
	throw Error(
		"Direct WebRTC exposes host network addresses to participants. Set SHOWBASE_ACCEPT_IP_EXPOSURE=yes to consent.",
	);
export const peerLimit = z.coerce
	.number()
	.int()
	.min(1)
	.max(1000)
	.parse(process.env.SHOWBASE_RTC_PEERS ?? 100);
export const stun = z
	.string()
	.regex(/^stun:[a-z0-9.-]+:[0-9]{1,5}$/i)
	.refine((s) => {
		const port = Number(s.slice(s.lastIndexOf(":") + 1));
		return port >= 1 && port <= 65535;
	})
	.optional()
	.parse(process.env.SHOWBASE_STUN);
const turnHost = process.env.SHOWBASE_TURN_HOST;
export const turnOnly = process.env.SHOWBASE_TURN_ONLY === "yes";
if (turnOnly && (!turnHost || policy !== "prefer-direct"))
	throw Error("TURN-only ICE requires a configured own TURN and prefer-direct");
if (turnHost && policy !== "prefer-direct")
	throw Error("Own TURN is permitted only in prefer-direct mode");
export const iceServers: (
	| string
	| {
			hostname: string;
			port: number;
			username: string;
			password: string;
			relayType: "TurnUdp";
	  }
)[] = stun ? [stun] : [];
const restSecret = z
	.string()
	.min(32)
	.optional()
	.parse(process.env.SHOWBASE_TURN_REST_SECRET);
if (restSecret && !turnHost)
	throw Error("TURN REST credentials require a configured TURN");
const turnAddress = turnHost
	? {
			hostname: z
				.string()
				.regex(/^[a-z0-9.-]+$/i)
				.parse(turnHost),
			port: z.coerce
				.number()
				.int()
				.min(1)
				.max(65535)
				.parse(process.env.SHOWBASE_TURN_PORT ?? 3478),
		}
	: undefined;
if (turnAddress && !restSecret)
	iceServers.push({
		...turnAddress,
		username: z.string().min(1).parse(process.env.SHOWBASE_TURN_USER),
		password: z.string().min(1).parse(process.env.SHOWBASE_TURN_PASSWORD),
		relayType: "TurnUdp",
	});
/** coturn / Pion TURN REST credentials belong to one negotiation. */
export function negotiationServers() {
	if (!turnAddress || !restSecret) return { iceServers };
	const expires = Math.floor(Date.now() / 1000) + 600;
	const credentials = (side: string) => {
		const username = `${expires}:${side}-${randomUUID()}`;
		return {
			username,
			credential: createHmac("sha1", restSecret)
				.update(username)
				.digest("base64"),
		};
	};
	const host = credentials("host");
	const turn = {
		urls:
			"turn:" +
			turnAddress.hostname +
			":" +
			turnAddress.port +
			"?transport=udp",
		...credentials("player"),
		only: turnOnly,
	};
	return {
		iceServers: [
			...iceServers,
			{
				...turnAddress,
				username: host.username,
				password: host.credential,
				relayType: "TurnUdp" as const,
			},
		],
		turn,
	};
}
