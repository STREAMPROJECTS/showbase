import { afterEach, beforeEach, expect, it, vi } from "vitest";
beforeEach(() => {
	vi.resetModules();
	for (const name of [
		"TRANSPORT",
		"ACCEPT_IP_EXPOSURE",
		"RTC_PEERS",
		"STUN",
		"TURN_HOST",
		"TURN_PORT",
		"TURN_USER",
		"TURN_PASSWORD",
		"TURN_REST_SECRET",
		"TURN_ONLY",
	])
		vi.stubEnv(`SHOWBASE_${name}`, undefined);
});
afterEach(() => vi.unstubAllEnvs());
const config = () => import("../apps/host-cli/rtc-config.js");
it("keeps discovery private until the organizer consents", async () => {
	expect((await config()).policy).toBe("protected");
	vi.resetModules();
	vi.stubEnv("SHOWBASE_TRANSPORT", "prefer-direct");
	await expect(config()).rejects.toThrow("exposes");
});
it("consent alone selects direct-only with no external ICE servers", async () => {
	vi.stubEnv("SHOWBASE_ACCEPT_IP_EXPOSURE", "yes");
	expect(await config()).toMatchObject({
		policy: "direct-only",
		iceServers: [],
	});
	vi.resetModules();
	vi.stubEnv("SHOWBASE_TURN_HOST", "localhost");
	await expect(config()).rejects.toThrow("only in prefer-direct");
});
it("allows the organizer's TURN credentials only on an explicitly configured host", async () => {
	vi.stubEnv("SHOWBASE_ACCEPT_IP_EXPOSURE", "yes");
	vi.stubEnv("SHOWBASE_TRANSPORT", "prefer-direct");
	vi.stubEnv("SHOWBASE_TURN_HOST", "localhost");
	vi.stubEnv("SHOWBASE_TURN_USER", "test");
	vi.stubEnv("SHOWBASE_TURN_PASSWORD", "test-only");
	expect((await config()).iceServers).toEqual([
		{
			hostname: "localhost",
			port: 3478,
			username: "test",
			password: "test-only",
			relayType: "TurnUdp",
		},
	]);
});
