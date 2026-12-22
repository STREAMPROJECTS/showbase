import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { afterEach, expect, test, vi } from "vitest";
import { createPlatform } from "../apps/platform/http.js";
import { TwitchFlow, pkceChallenge } from "../apps/platform/twitch-flow.js";
import { SupabasePlatform } from "../apps/platform/supabase.js";
import { TwitchDirectory } from "../apps/platform/twitch-streams.js";

const random = () => randomBytes(32).toString("base64url");
const origin = "https://showbase.test";
afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

test("native handoff authenticates origin, purpose, device state, verifier and expiry", () => {
	const secret = random(),
		flow = new TwitchFlow(origin, secret),
		verifier = random(),
		state = random();
	const { cookie, data } = flow.begin(
		new URLSearchParams({
			port: "45678",
			challenge: pkceChallenge(verifier),
			state,
			returnTo: "//wrong.invalid",
		}),
	);
	expect(flow.read(cookie).route).toBe("#home");
	expect(() =>
		new TwitchFlow("https://another.test", secret).read(cookie),
	).toThrow();
	expect(() => flow.begin(new URLSearchParams({ port: "80" }))).toThrow();
	const params = flow.authorizeParams(data);
	expect(params.get("code_challenge")).toBe(pkceChallenge(verifier));
	if (!data.desktop) throw Error("Missing native attempt");
	const code = randomUUID(),
		callback = new URL(flow.callbackToHost(data.desktop, code));
	expect(callback.origin).toBe("http://127.0.0.1:45678");
	const input = {
		state,
		verifier,
		code: callback.searchParams.get("code") ?? "",
	};
	expect(flow.redeem(input)).toBe(code);
	for (const change of [
		{ code: cookie },
		{ state: random() },
		{ verifier: random() },
	])
		expect(() => flow.redeem({ ...input, ...change })).toThrow();
	vi.spyOn(Date, "now").mockReturnValue(Date.now() + 300001);
	expect(() => flow.read(cookie)).toThrow();
	expect(() => flow.redeem(input)).toThrow();
});

test("mock GoTrue through actual BFF handles cancellation, verifier mismatch, one-time callback and isolated web/native cookies", async () => {
	const siteFetch = fetch,
		rawCode = randomUUID(),
		owner = randomUUID(),
		activeCodes = new Map<string, string>();
	vi.stubEnv("SHOWBASE_TWITCH_AUTH", "yes");
	vi.stubEnv("SHOWBASE_TWITCH_BFF_KEY", random());
	let withdrawals = 0;
	let identityOwner = owner,
		linkChallenge = "";
	vi.stubEnv("TWITCH_CLIENT_ID", "event-client");
	vi.stubEnv("TWITCH_CLIENT_SECRET", "fixture");
	vi.stubEnv("SHOWBASE_TWITCH_EVENT_SECRET", random());
	let access = "test-web",
		linked = true;
	vi.stubGlobal("fetch", async (input: string | URL, options: RequestInit) => {
		const url = new URL(input);
		expect(url.origin).toBe("https://auth.test");
		if (url.pathname.endsWith("/sb_twitch_read"))
			return Response.json({
				state: "fresh",
				streams: [],
				checked: ["321"],
				app: null,
				channels: ["321", "654"].map((id) => ({
					id,
					login: "presenter",
					name: "Presenter",
					avatar: "",
					roomCode: null,
					gameId: null,
				})),
			});
		if (url.pathname.endsWith("/sb_twitch_revoke")) {
			withdrawals++;
			return Response.json(true);
		}
		if (url.pathname.endsWith("/token")) {
			const { auth_code, code_verifier } = JSON.parse(String(options.body));
			if (
				!activeCodes.has(auth_code) ||
				activeCodes.get(auth_code) !== pkceChallenge(code_verifier)
			)
				return Response.json({}, { status: 400 });
			activeCodes.delete(auth_code);
			return Response.json({
				access_token: access,
				refresh_token: access + "-refresh",
				provider_token: "must-not-leak",
			});
		}
		if (url.pathname.endsWith("/identities/authorize")) {
			linkChallenge = url.searchParams.get("code_challenge") ?? "";
			return Response.json({
				url: "https://id.twitch.tv/oauth2/authorize?state=generated-by-gotrue",
			});
		}
		if (url.pathname.endsWith("/user"))
			return Response.json({
				id: identityOwner,
				email: "private@example.test",
				identities: linked
					? [
							{
								provider: "twitch",
								identity_data: {
									sub: "321",
									preferred_username: "presenter",
									full_name: "Presenter",
									picture: "https://static-cdn.jtvnw.net/avatar.jpg",
								},
							},
						]
					: [],
			});
		if (url.pathname.endsWith("/sb_profiles"))
			return Response.json([{ name: "Host", twitch_discovery_id: null }]);
		if (url.pathname.endsWith("/sb_library"))
			return Response.json([{ game_id: "owned" }]);
		throw Error("Unexpected upstream");
	});
	let platform: ReturnType<typeof createPlatform>;
	const server = createServer((req, res) => {
		void platform.handle(req, res);
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	const address = server.address();
	if (!address || typeof address === "string") throw Error();
	const site = "http://127.0.0.1:" + address.port;
	platform = createPlatform({
		origin: site,
		supabase: {
			url: "https://auth.test",
			publishableKey: "sb_publishable_test",
		},
	});
	const call = (path: string, cookie = "", data?: object) =>
		siteFetch(site + path, {
			redirect: "manual",
			method: data ? "POST" : "GET",
			headers: {
				Cookie: cookie,
				Origin: site,
				...(data ? { "Content-Type": "application/json" } : {}),
			},
			...(data ? { body: JSON.stringify(data) } : {}),
		});
	const cookies = (r: Response) =>
		r.headers
			.getSetCookie()
			.map((c) => c.split(";")[0])
			.join("; ");
	try {
		const profile = await call("/api/streamer?id=321");
		expect(profile.status).toBe(200);
		expect(profile.headers.get("cache-control")).toContain("no-store");
		expect(await profile.json()).toEqual({
			profile: {
				id: "321",
				login: "presenter",
				name: "Presenter",
				avatar: "",
				hostOnline: true,
				twitchLive: false,
			},
		});
		expect(await (await call("/api/streamer?id=654")).json()).toMatchObject({
			profile: { hostOnline: true, twitchLive: null },
		});
		expect((await call("/api/streamer?id=987")).status).toBe(404);
		expect(await (await call("/api/streams")).json()).toEqual({
			status: "ok",
			streams: [],
		});
		const eventId = randomUUID(),
			at = new Date().toISOString();
		const event = JSON.stringify({
			subscription: {
				type: "user.authorization.revoke",
				version: "1",
				condition: { client_id: "event-client" },
				transport: { method: "webhook", callback: site + "/api/twitch/revoke" },
			},
			event: { client_id: "event-client", user_id: "321" },
		});
		const deliver = (
			sig: string,
			timestamp = at,
			type = "notification",
			raw = event,
		) =>
			siteFetch(site + "/api/twitch/revoke", {
				method: "POST",
				headers: {
					"Twitch-Eventsub-Message-Id": eventId,
					"Twitch-Eventsub-Message-Timestamp": timestamp,
					"Twitch-Eventsub-Message-Type": type,
					"Twitch-Eventsub-Message-Signature": "sha256=" + sig,
				},
				body: raw,
			});
		const sign = (raw: string) =>
			createHmac("sha256", process.env.SHOWBASE_TWITCH_EVENT_SECRET ?? "")
				.update(eventId + at + raw)
				.digest("hex");
		const subscription = JSON.parse(event).subscription;
		const webhookChallenge = random();
		const verification = JSON.stringify({ subscription, challenge: webhookChallenge });
		const verified = await deliver(
			sign(verification),
			at,
			"webhook_callback_verification",
			verification,
		);
		expect(verified.status).toBe(200);
		expect(verified.headers.get("content-type")).toMatch(/^text\/plain/);
		expect(await verified.text()).toBe(webhookChallenge);
		const removed = JSON.stringify({
			subscription: {
				...subscription,
				status: "notification_failures_exceeded",
			},
		});
		const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
		expect(
			(await deliver(sign(removed), at, "revocation", removed)).status,
		).toBe(204);
		expect(warning).toHaveBeenCalledWith(
			JSON.stringify({
				event: "twitch_eventsub_subscription_revoked",
				reason: "notification_failures_exceeded",
			}),
		);
		expect(withdrawals).toBe(0);
		const sig = sign(event);
		expect((await deliver("0".repeat(64))).status).toBe(403);
		expect(
			(await deliver(sig, new Date(Date.now() - 660000).toISOString())).status,
		).toBe(403);
		expect((await deliver(sig)).status).toBe(204);
		expect(withdrawals).toBe(1);
		const start = await call(
			"/api/twitch/start?returnTo=%23game%2Fshowbase.test-game",
		);
		const auth = new URL(start.headers.get("location") ?? "");
		expect(auth.origin).toBe("https://auth.test");
		expect(auth.searchParams.get("redirect_to")).toBe(
			site + "/api/twitch/callback",
		);
		expect(start.headers.getSetCookie()[0]).toContain("HttpOnly; SameSite=Lax");
		const attempt = cookies(start);
		expect(
			(
				await call("/api/twitch/callback?error=access_denied", attempt)
			).headers.get("location"),
		).toBe("/?twitch=cancelled#game/showbase.test-game");
		const cb = "/api/twitch/callback?code=" + rawCode;
		activeCodes.set(rawCode, auth.searchParams.get("code_challenge") ?? "");
		const other = await call("/api/twitch/start");
		expect((await call(cb, cookies(other))).headers.get("location")).toContain(
			"failed",
		);
		const web = await call(cb, attempt);
		expect(web.headers.get("location")).toBe("/#game/showbase.test-game");
		expect(cookies(web)).not.toContain("must-not-leak");
		await expect(
			(await call("/api/session", cookies(web))).json(),
		).resolves.toEqual({
			user: {
				id: owner,
				name: "Host",
				twitchLinked: true,
				twitch: {
					id: "321",
					login: "presenter",
					name: "Presenter",
					avatar: "https://static-cdn.jtvnw.net/avatar.jpg",
				},
				discoveryEnabled: false,
				// No profile look saved yet: the defaults and the Twitch picture.
				style: { bio: "", background: "violet", avatar: "twitch", accent: "lime", frame: "none", title: "", avatarVersion: 0 },
				picture: "https://static-cdn.jtvnw.net/avatar.jpg",
			},
			library: ["owned"],
		});
		expect((await call(cb, attempt)).headers.get("location")).toContain(
			"failed",
		);
		expect((await call("/api/twitch/link", cookies(web), {})).status).toBe(409);
		linked = false;
		const link = await call("/api/twitch/link", cookies(web), {});
		expect(await link.json()).toEqual({
			url: "https://id.twitch.tv/oauth2/authorize?state=generated-by-gotrue",
		});
		linked = true;
		activeCodes.set(rawCode, linkChallenge);
		identityOwner = randomUUID();
		const refused = await call(cb, cookies(link));
		expect(refused.headers.get("location")).toBe("/?twitch=failed#profile");
		expect(cookies(refused)).not.toContain(access);
		identityOwner = owner;
		activeCodes.set(rawCode, linkChallenge);
		const migration = await call(cb, cookies(link));
		expect(migration.headers.get("location")).toBe("/#profile");
		expect(
			(await (await call("/api/session", cookies(migration))).json()).user.id,
		).toBe(owner);
		const verifier = random(),
			state = random(),
			challenge = pkceChallenge(verifier);
		const native = await call(
			"/api/twitch/start?" +
				new URLSearchParams({ port: "34567", state, challenge }),
		);
		const consentPage = await native.text();
		expect(consentPage).toContain("Продолжить через Twitch");
		// Under the site's no-referrer policy browsers submit this form with "Origin: null", which approve refuses.
		expect(consentPage).toContain('<meta name="referrer" content="same-origin">');
		expect(native.headers.get("referrer-policy")).toBe("same-origin");
		const inline = /<style>([^<]*)<\/style>/.exec(consentPage)?.[1] ?? "";
		expect(native.headers.get("content-security-policy")).toContain(
			`style-src 'sha256-${createHash("sha256").update(inline).digest("base64")}'`,
		);
		expect(
			(
				await siteFetch(site + "/api/twitch/approve", {
					method: "POST",
					headers: { Cookie: cookies(native), Origin: "https://foreign.test" },
					redirect: "manual",
				})
			).status,
		).toBe(403);
		const approved = await siteFetch(site + "/api/twitch/approve", {
			method: "POST",
			headers: { Cookie: cookies(native), Origin: site },
			redirect: "manual",
		});
		expect(
			new URL(approved.headers.get("location") ?? "").searchParams.get(
				"code_challenge",
			),
		).toBe(challenge);
		activeCodes.set(rawCode, challenge);
		access = "test-native";
		const nativeCallback = await call(cb, cookies(native));
		expect(cookies(nativeCallback)).not.toContain(access);
		const opaque = new URL(
			nativeCallback.headers.get("location") ?? "",
		).searchParams.get("code");
		const exchange = { code: opaque, state, verifier };
		expect(
			(await call("/api/twitch/exchange", "", { ...exchange, state: random() }))
				.status,
		).toBe(400);
		const nativeSession = await call("/api/twitch/exchange", "", exchange);
		expect(nativeSession.status).toBe(200);
		expect(cookies(nativeSession)).toContain(access);
		expect((await call("/api/twitch/exchange", "", exchange)).status).toBe(400);
	} finally {
		platform.close();
		server.closeAllConnections();
		await new Promise<void>((r) => server.close(() => r()));
	}
});

test("mock Helix honors batching, cached app credentials, 401 retry, 429 backoff and privacy reread", async () => {
	const flow = new TwitchFlow(origin, random()),
		ids = ["101", "202"];
	let calls = 0,
		mints = 0,
		status = 401,
		delay = 0,
		shouldRefresh = true,
		restricted = false,
		app: string | null = null,
		rows: unknown[] = [];
	const channels = () =>
		ids.map((id) => ({
			id,
			avatar: "https://bad.test/image",
			gameId: "game",
			roomCode: "1234AAAA",
		}));
	const directory = new TwitchDirectory(
		"test",
		"fake",
		flow,
		async (name, args) => {
			if (name === "sb_twitch_read")
				return {
					state: delay ? "backoff" : shouldRefresh ? "refresh" : "fresh",
					channels: restricted ? [] : channels(),
					streams: rows,
					checked: ["101", "202"],
					app,
				};
			shouldRefresh = false;
			delay = Number(args.p_delay);
			rows = args.p_streams as unknown[];
			app = args.p_app as string | null;
			return true;
		},
		async (url, opts) => {
			const u = new URL(String(url));
			if (u.pathname === "/oauth2/token") {
				mints++;
				return Response.json({
					access_token: "app-" + mints,
					expires_in: 20000,
				});
			}
			if (u.pathname === "/oauth2/validate")
				return Response.json({ client_id: "test", expires_in: 20000 });
			expect(u.origin).toBe("https://api.twitch.tv");
			expect(u.searchParams.getAll("user_id")).toEqual(ids);
			expect(u.searchParams.get("first")).toBe("100");
			expect(opts?.redirect).toBe("error");
			calls++;
			if (status !== 200) {
				const start = status;
				if (status === 401) status = 200;
				return new Response("", { status: start });
			}
			return Response.json({
				data: [
					// A broadcast with an address nobody expects: it is left out, the others stay.
					{ user_id: "101", user_name: "", user_login: "", type: "live", title: "", viewer_count: -1, language: "ru", thumbnail_url: "nowhere" },
					{
						user_id: "101",
						user_name: "Channel",
						user_login: "channel",
						type: "live",
						title: "Live show",
						viewer_count: 6,
						language: "ru",
						thumbnail_url:
							"https://static-cdn.jtvnw.net/preview-{width}x{height}.jpg",
					},
				],
			});
		},
	);
	expect(await directory.get()).toEqual({
		status: "ok",
		streams: [
			{
				id: "101",
				name: "Channel",
				login: "channel",
				twitchLive: true,
				hostOnline: true,
				title: "Live show",
				viewers: 6,
				language: "ru",
				avatar: "",
				roomCode: "1234AAAA",
				gameId: "game",
				thumbnail: "https://static-cdn.jtvnw.net/preview-640x360.jpg",
			},
		],
	});
	expect(calls).toBe(2);
	expect(mints).toBe(2);
	expect(await directory.get("101")).toMatchObject({
		profile: { twitchLive: true, hostOnline: true },
	});
	expect(await directory.get("202")).toMatchObject({
		profile: { twitchLive: false, hostOnline: true },
	});
	restricted = true;
	expect(await directory.get()).toEqual({ status: "ok", streams: [] });
	restricted = false;
	shouldRefresh = true;
	status = 429;
	expect(await directory.get()).toEqual({ status: "unavailable", streams: [] });
	expect(delay).toBe(60);
	await directory.get();
	expect(calls).toBe(3);
	expect(mints).toBe(2);
	expect(app).not.toContain("app-2");
	delay = 0;
	shouldRefresh = true;
	status = 503;
	expect(await directory.get()).toEqual({ status: "unavailable", streams: [] });
});

test("expired host heartbeat returns 401 without rotating the native refresh cookie", async () => {
	const request = vi
		.fn<typeof fetch>()
		.mockResolvedValue(new Response(null, { status: 401 }));
	const platform = new SupabasePlatform(
		{ url: "https://provider.test", publishableKey: "sb_publishable_test" },
		request,
	);
	const ctx = {
		tokens: { access: "expired-test", refresh: "private-test" },
		setTokens: vi.fn(),
	};
	await expect(
		platform.hostPresence("f".repeat(64), true, ctx),
	).rejects.toMatchObject({ status: 401 });
	expect(request).toHaveBeenCalledTimes(1);
	expect(String(request.mock.calls[0]?.[0])).toBe(
		"https://provider.test/rest/v1/rpc/sb_host_presence",
	);
	expect(JSON.stringify(request.mock.calls)).not.toContain(ctx.tokens.refresh);
	expect(ctx.setTokens).not.toHaveBeenCalled();
});

test("device cap points the organizer to their own device list; other database errors remain generic", async () => {
	const owner = randomUUID();
	const ctx = { tokens: { access: "session-test" }, setTokens: vi.fn() };
	let message = "device limit";
	const store = new SupabasePlatform(
		{ url: "https://auth.test", publishableKey: "sb_publishable_test" },
		async (url) =>
			new URL(String(url)).pathname === "/auth/v1/user"
				? Response.json({ id: owner })
				: Response.json({ code: "P0001", message }, { status: 400 }),
	);
	const registration = {
		device: "a".repeat(64),
		code: "ABCD1234",
		revoke: false,
	};
	await expect(store.manageDevice(registration, ctx)).rejects.toMatchObject({
		status: 409,
		message: expect.stringContaining("Устройства"),
	});
	message = "room reserved";
	await expect(store.manageDevice(registration, ctx)).rejects.toMatchObject({
		status: 400,
	});
});
