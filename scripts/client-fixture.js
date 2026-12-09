// Design-review fixture for the Host client. It stands in for the WebView2 bridge in an ordinary
// browser and is never packaged: the installer copies only apps/client and dist/apps/client.
(() => {
	const scene = new URLSearchParams(location.search).get("scene") || "idle";
	const now = Date.now();
	const catalog = [
		{ id: "lotomal", title: "Lotomal", tagline: "Числа, карточки и живой ведущий.", description: "Настольное лото с живым ведущим. Комната запускается в Showbase на компьютере ведущего, игроки входят по одной ссылке с телефона.", status: "available", category: "Лото", version: "0.2.0", developer: "Showbase", players: "Игроки и зрители", free: false },
		{ id: "wheel-show", title: "Поле чудес", tagline: "Три игрока, слово и барабан.", description: "Будущий формат шоу со словами.", status: "soon", category: "Слова", version: "", developer: "Showbase", players: "3 игрока", free: false },
	];
	const running = scene === "running";
	const signedIn = scene !== "guest";
	const model = {
		host: { version: "0.5.0", build: "fixture · design review", preview: false, lab: false, site: "https://showbase-swart.vercel.app" },
		runtime: {
			installed: scene !== "fresh", running, online: running, localReady: running, publicPilot: running, platformReady: true,
			guestOpen: true, listed: false, hasRoomPassword: false, mode: "direct-only", modeChosen: scene !== "fresh", code: running ? "7F3A91C2" : null,
			data: "C:\\Users\\Organizer\\AppData\\Local\\Showbase\\Alpha\\ShowbaseData", catalog,
			games: [{ id: "lotomal", title: "Lotomal" }, { id: "quiz-board", title: "Своя кнопка" }, { id: "showbase.test-game", title: "Счётчик" }],
			gameId: "lotomal", gameTitle: "Lotomal", summary: "Настольное лото с живым ведущим.", category: "Лото", version: "0.2.0",
			participants: running ? [{ id: "p1", name: "Арина", role: "player" }, { id: "p2", name: "Max_Play", role: "player" }, { id: "p3", name: "Тимур", role: "player" }, { id: "p4", name: "nightowl", role: "spectator" }] : [],
			pairingId: "",
		},
		acknowledged: true, busy: false, stopped: false, notice: "",
		events: ["12:01:04    Открыт Showbase Host", "12:03:40    Лобби запущено", "12:03:42    Связь с relay установлена"],
		account: { id: signedIn ? "me" : "", name: signedIn ? "Ведущий Олег" : "", avatar: "", twitch: signedIn, discovery: true, library: signedIn ? ["lotomal"] : [], signingIn: false, signingOut: false, cloud: true, twitchAvatar: "", style: { bio: "", background: "violet", avatar: "twitch", accent: "lime", frame: "none", title: "", avatarVersion: 0 } },
		streams: { loading: false, status: "ok", items: [] },
		update: { busy: false, status: "", pending: "" },
		autostart: { available: true, enabled: false },
	};
	const social = {
		me: { id: "me", name: "Ведущий Олег", avatar: null, friendCode: "K7M2Q9XD" },
		friends: [
			{ id: "f1", name: "Арина", avatar: null, status: "online", lastSeen: now - 20000, squadId: "s1" },
			{ id: "f2", name: "Max_Play", avatar: null, status: "online", lastSeen: now - 40000, squadId: "s1" },
			{ id: "f3", name: "Тимур", avatar: null, status: "online", lastSeen: now - 5000, squadId: null },
			{ id: "f4", name: "nightowl", avatar: null, status: "offline", lastSeen: now - 3600000 * 3, squadId: null },
			{ id: "f5", name: "Лиза К.", avatar: null, status: "offline", lastSeen: now - 86400000 * 2, squadId: null },
		],
		incoming: [{ id: "r1", name: "Pixel_Gosha", avatar: null, at: now - 600000 }],
		outgoing: [{ id: "r2", name: "Соня", avatar: null, at: now - 7200000 }],
		squad: { id: "s1", name: "Вечерний лото-клуб", leaderId: "me", createdAt: now - 86400000, members: [
			{ id: "me", name: "Ведущий Олег", avatar: null, status: "online", leader: true },
			{ id: "f1", name: "Арина", avatar: null, status: "online", leader: false },
			{ id: "f2", name: "Max_Play", avatar: null, status: "online", leader: false },
		], invited: [{ id: "f3", name: "Тимур" }], lobby: running ? { code: "7F3A91C2", gameId: "lotomal", sharedAt: now - 60000 } : null },
		squadInvites: [{ squadId: "s9", name: "Ночные стримеры", from: { id: "f4", name: "nightowl" }, at: now - 300000 }],
		limits: { friends: 200, squadMembers: 200 },
	};
	const day = 86400000;
	const stats = {
		total: { games: 23, wins: 4, seconds: 11520, bestRank: 1 },
		games: [{ gameId: "lotomal", title: "Lotomal", games: 23, wins: 4, seconds: 11520, bestRank: 1, hosted: 6, bestCrowd: 14, lastPlayed: new Date(now - day).toISOString(), achievements: [
			{ id: "first-game", title: "Я только посмотреть", description: "Сыграть первый раунд.", earned: true, earnedAt: new Date(now - 20 * day).toISOString() },
			{ id: "first-win", title: "Новичкам везёт", description: "Выиграть раунд.", earned: true, earnedAt: new Date(now - 18 * day).toISOString() },
			{ id: "podium", title: "Почти чемпион", description: "Занять место с первого по третье.", earned: true, earnedAt: new Date(now - 18 * day).toISOString() },
			{ id: "regular", title: "Свой человек", description: "Сыграть 10 раундов.", earned: true, earnedAt: new Date(now - 6 * day).toISOString() },
			{ id: "champion", title: "Гроза стримов", description: "Выиграть 10 раундов.", earned: false, earnedAt: null },
			{ id: "marathon", title: "Ещё одну и спать", description: "Провести в игре 1 час.", earned: true, earnedAt: new Date(now - 3 * day).toISOString() },
			{ id: "host-first", title: "Первый эфир", description: "Провести первый раунд как ведущий.", earned: true, earnedAt: new Date(now - 5 * day).toISOString() },
			{ id: "host-regular", title: "Голос барабана", description: "Провести 10 раундов как ведущий.", earned: false, earnedAt: null },
			{ id: "host-crowd", title: "Полный зал", description: "Провести раунд, в котором сыграли 10 человек.", earned: true, earnedAt: new Date(now - 2 * day).toISOString() },
			{ id: "host-arena", title: "Аншлаг", description: "Провести раунд, в котором сыграли 50 человек.", earned: false, earnedAt: null },
		] }],
	};
	const listeners = [];
	const push = () => {
		for (const l of listeners) l({ data: { push: "state", data: structuredClone(model) } });
	};
	const reply = (id, data, ok = true) =>
		setTimeout(() => {
			for (const l of listeners) l({ data: ok ? { id, ok, data } : { id, ok, error: data } });
		}, 60);
	window.chrome = { webview: {
		addEventListener: (_type, listener) => listeners.push(listener),
		postMessage({ id, op, args }) {
			if (op === "hello") return reply(id, structuredClone(model));
			if (op === "platform" && args.path === "/api/profile" && signedIn) {
				const { name, ...style } = args.body;
				const emoji = { fox: "🦊", owl: "🦉", robot: "🤖", crown: "👑" };
				Object.assign(model.account, { name, style, avatar: emoji[style.avatar] ?? (style.avatar === "twitch" ? "" : "🎲") });
				push();
				return reply(id, { status: 200, body: { user: { id: "me", name, style }, library: model.account.library } });
			}
			if (op === "platform" && args.path === "/api/profile-stats") return reply(id, signedIn ? { status: 200, body: stats } : { status: 401, body: {} });
			if (op === "platform") return reply(id, signedIn ? { status: scene === "nosocial" ? 503 : 200, body: scene === "nosocial" ? { error: "Друзья и кланы появятся после обновления сервера." } : social } : { status: 401, body: {} });
			if (op === "lobbies") return reply(id, [{ code: "7F3A91C2", gameId: "lotomal", title: "Lotomal" }, { code: "B04D22E1", gameId: "lotomal", title: "Lotomal" }, { code: "19C0FFEE", gameId: "showbase.test-game", title: "Счётчик" }]);
			if (op === "copy") return reply(id, null);
			if (op === "broker" && args.cmd === "start") { model.runtime.running = true; push(); }
			if (op === "broker" && args.cmd === "mode") { model.runtime.modeChosen = true; push(); }
			reply(id, null);
		},
	} };
})();
