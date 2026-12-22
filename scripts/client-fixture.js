// Design-review fixture for the Host client. It stands in for the WebView2 bridge in an ordinary
// browser and is never packaged: the installer copies only apps/client and dist/apps/client.
(() => {
	const scene = new URLSearchParams(location.search).get("scene") || "idle";
	const now = Date.now();
	// The signed-in account; a real id, as the client opens its public page on the site by it.
	const me = "5b0c9a7e-3f1d-4c2a-9e6b-7d8f0a1b2c3d";
	// Mirrors the production /api/catalog (December 2026) so the review sees every real card.
	const catalog = [
		{"id": "lotomal", "title": "Lotomal", "tagline": "Числа, карточки и живой ведущий.", "description": "Русское лото для стрима с живым ведущим. Стример запускает игру в Showbase на своём компьютере — он же и сервер игры, сайт Showbase только помогает игрокам его найти. Зрители заходят по одной ссылке с телефона или компьютера, входят через Twitch и получают свою карточку: 15 чисел от 1 до 90.\n\nВедущий тянет бочонки на своём экране или поручает это оператору. Каждое выпавшее число появляется у всех игроков и на сцене OBS, а отмечать его на карточке каждый игрок должен сам: зевнул — пропустил. Кто первым закроет все 15 чисел, забирает раунд.\n\nПока лобби набирается, сцена OBS показывает код комнаты и кто уже зашёл, во время игры — последний бочонок и все выпавшие числа. Пока ждут начала, игроки выбирают, чем закрашивать числа: готовые стили или свой. Победы и достижения попадают в профиль Showbase. Очки виртуальные: без ставок и денежных призов.", "status": "available", "category": "Лото", "version": "0.2.1", "developer": "Showbase", "players": "До 500 игроков", "free": true},
		{"id": "wheel-show", "title": "Поле чудес", "tagline": "Три игрока, слово и барабан.", "description": "Шоу со словами для стрима. На табло спрятано слово, ведущий читает задание, а трое игроков по очереди крутят барабан и открывают буквы. За каждую букву идут очки, «банкрот» их сжигает, «плюс» открывает любую букву, за три буквы подряд выносят две шкатулки.\n\nИгра идёт как на телевидении: три тура, финал победителей и суперигра с минутой на слово. Слова ведущий загадывает сам, готовит списком заранее или берёт готовые с заданиями.\n\nЗрители заходят по одной ссылке и просятся за барабан, ведущий выбирает троих или сажает случайных. Игроку без телефона хватит имени: его ответы вводит ведущий. Барабан крутится на экране или стоит настоящий. Для эфира есть сцена OBS с табло, барабаном и счётом. Очки виртуальные: без ставок и денежных призов.", "status": "available", "category": "Слова", "version": "0.1.0", "developer": "Showbase", "players": "3 игрока и зрители", "free": true},
		{"id": "quiz-board", "title": "Своя игра", "tagline": "Оригинальная «Своя игра»: табло тем, кнопка, кот в мешке и финал.", "description": "Оригинальная «Своя игра» (SIGame): те же правила и тот же стол, что в SIGame Online. Ведущий выбирает пак в библиотеке паков — готовые русские паки сообщества скачиваются в один клик — загружает свой файл .siq или собирает пак прямо в лобби. Картинки, звук и видео из пака видят все за столом.\n\nЗа столом до 12 игроков, остальные смотрят. Ведущий — человек, игроки по умолчанию отвечают голосом, как на эфире; тип игры можно сменить на упрощённую, квиз или игру по очереди. Вопросы со ставкой, кот в мешке, вопросы без риска и финальный раунд работают как в оригинале.\n\nИгроки заходят по одной ссылке и входят через Twitch. Игра идёт на компьютере ведущего, паки остаются у него. Очки виртуальные: без ставок на деньги и призов.", "status": "available", "category": "Викторина", "version": "0.2.0", "developer": "Paracetamol", "players": "До 12 игроков и зрители", "free": true},
		{"id": "poker-table", "title": "Покер", "tagline": "Турнир за одним столом, и все видят друг друга.", "description": "Турнирный покер для стрима: безлимитный техасский холдем, где все видят друг друга. За столом до восьми игроков, у каждого своя камера и микрофон, карты приходят прямо в браузер телефона или компьютера.\n\nВедущий рассаживает людей, выбирает блайнды и докупы, а дальше стол ведёт себя сам: сдаёт карты, считает банки, следит за временем на ход и повышает блайнды. Ведущий может сесть за стол вместе со всеми. На сцене OBS видны стол и камеры, а закрытые карты зрители увидят, только если ведущий это включит.\n\nИгра идёт на фишки: их нельзя ни купить, ни обменять, денег в игре нет.", "status": "available", "free": true, "category": "Карты", "version": "0.1.0", "cover": "/art/poker.webp", "developer": "Paracetamol", "players": "До 8 игроков и зрители"},
	];
	const rehearsal = scene === "rehearsal";
	const running = scene === "running" || rehearsal;
	const signedIn = scene !== "guest";
	const model = {
		host: { version: "1.0.0", build: "fixture · design review", preview: false, lab: false, site: "https://showbase-swart.vercel.app" },
		runtime: {
			installed: scene !== "fresh", running, online: running, localReady: running, publicPilot: running, platformReady: true,
			guestOpen: true, codeAlways: true, listed: false, hasRoomPassword: false, mode: "prefer-direct", modeChosen: true, code: running ? "7F3A91C2" : null,
			data: "C:\\Users\\Organizer\\AppData\\Local\\Showbase\\Alpha\\ShowbaseData", catalog,
			games: [{ id: "lotomal", title: "Lotomal", version: "0.3.0", installed: scene !== "fresh" }, { id: "quiz-board", title: "Своя игра", version: "0.4.0", installed: true }, { id: "wheel-show", title: "Поле чудес", version: "0.1.0", installed: false }, { id: "poker-table", title: "Покер", version: "0.1.0", installed: false }],
			gameId: "lotomal", gameTitle: "Lotomal", summary: "Настольное лото с живым ведущим.", category: "Лото", version: "0.3.0",
			participants: running ? [{ id: "p1", name: "Арина", role: "player", path: "direct", rtt: 20, drops: 0 }, { id: "p2", name: "Max_Play", role: "player", path: "direct", rtt: 380, drops: 1 }, { id: "p3", name: "Тимур", role: "player", path: "direct", rtt: 60, drops: 4 }, { id: "p4", name: "nightowl", role: "spectator" }] : [],
			waiting: running ? [{ id: "w1", name: "Kostya_Show", role: "player", state: "connecting", drops: 0, minutes: 0 }, { id: "w2", name: "Лиза К.", role: "player", state: "failed", reason: "full", drops: 0, minutes: 2 }, { id: "w3", name: "Очень_Длинное_Имя_Игрока_Twitch", role: "player", state: "lost", drops: 2, minutes: 5 }] : [],
			readiness: running ? { checking: false, items: [
				{ id: "screen", status: "ok", title: "Экран ведущего", text: "Открыт." },
				{ id: "site", status: "ok", title: "Вход из интернета", text: "Ссылка игрока открывается и ведёт в ваше лобби." },
				{ id: "network", status: "ok", title: "Ваш интернет", text: "Подходит для прямых подключений. Кого не пустит своя сеть, тот играет через сервер Showbase." },
				{ id: "players", status: "warn", title: "Игроки", text: "1 игрок не смог войти. Причины в списке участников." },
				{ id: "scene", status: "info", title: "Сцена OBS", text: "Не открыта. Нужна, только если вы ведёте стрим." },
			] } : null,
			pairingId: "", rehearsal, scene: "http://127.0.0.1:4380/obs/", past: { count: 14, bytes: 73400320, days: 30 },
			operators: running ? [{ id: "o1", name: "Помощница_Вера", role: "admin", path: "direct", rtt: 45, drops: 0, online: true }, { id: "o2", name: "Звукорежиссёр", role: "admin", drops: 0, online: false }] : [],
		},
		acknowledged: true, busy: false, stopped: false, notice: "",
		events: ["12:01:04    Открыт Showbase Host", "12:03:40    Лобби запущено", "12:03:42    Связь с relay установлена"],
		account: { id: signedIn ? me : "", name: signedIn ? "Ведущий Олег" : "", avatar: "", twitch: signedIn, discovery: true, library: signedIn ? ["lotomal"] : [], signingIn: false, signingOut: false, cloud: true, twitchAvatar: "", style: { bio: "", background: "violet", avatar: "twitch", accent: "lime", frame: "none", title: "", avatarVersion: 0 } },
		streams: { loading: false, status: "ok", items: [] },
		update: { busy: false, status: "", pending: "" },
		autostart: { available: true, enabled: false },
	};
	const social = {
		me: { id: me, name: "Ведущий Олег", avatar: null, friendCode: "K7M2Q9XD" },
		friends: [
			{ id: "f1", name: "Арина", avatar: null, status: "online", lastSeen: now - 20000, squadId: "s1" },
			{ id: "f2", name: "Max_Play", avatar: null, status: "online", lastSeen: now - 40000, squadId: "s1" },
			{ id: "f3", name: "Тимур", avatar: null, status: "online", lastSeen: now - 5000, squadId: null },
			{ id: "f4", name: "nightowl", avatar: null, status: "offline", lastSeen: now - 3600000 * 3, squadId: null },
			{ id: "f5", name: "Лиза К.", avatar: null, status: "offline", lastSeen: now - 86400000 * 2, squadId: null },
		],
		incoming: [{ id: "r1", name: "Pixel_Gosha", avatar: null, at: now - 600000 }],
		outgoing: [{ id: "r2", name: "Соня", avatar: null, at: now - 7200000 }],
		squad: { id: "s1", name: "Вечерний лото-клуб", leaderId: me, createdAt: now - 86400000, members: [
			{ id: me, name: "Ведущий Олег", avatar: null, status: "online", leader: true },
			{ id: "f1", name: "Арина", avatar: null, status: "online", leader: false },
			{ id: "f2", name: "Max_Play", avatar: null, status: "online", leader: false },
		], invited: [{ id: "f3", name: "Тимур" }], lobby: running && !rehearsal ? { code: "7F3A91C2", gameId: "lotomal", sharedAt: now - 60000 } : null },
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
	// Checks send the same news the Host would send by itself.
	addEventListener("fixture:push", push);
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
				return reply(id, { status: 200, body: { user: { id: me, name, style }, library: model.account.library } });
			}
			if (op === "platform" && args.path === "/api/profile-stats") return reply(id, signedIn ? { status: 200, body: stats } : { status: 401, body: {} });
			// A friend's profile as the platform returns it (profile-view.sql): their look, games and achievements.
			if (op === "platform" && args.path === "/api/profile-view") {
				const person = [...social.friends, ...(social.squad?.members ?? [])].find((f) => f.id === args.body?.user);
				if (!signedIn) return reply(id, { status: 401, body: {} });
				if (!person) return reply(id, { status: 403, body: { error: "Профиль видят только друзья и участники вашего клана." } });
				return reply(id, { status: 200, body: {
					id: person.id, name: person.name, avatar: person.avatar ?? null,
					style: { bio: "Собираю полные карточки с 2019 года", background: "ocean", accent: "pink", frame: "stars", title: "first-win" },
					online: person.status === "online", friends: 14, squad: social.squad?.name ?? null, library: ["lotomal", "quiz-board"],
					stats: { total: stats.total, games: stats.games.map((g) => ({ ...g, games: 7, wins: 2, hosted: 0, achievements: g.achievements.map((x, i) => ({ ...x, earned: i < 3 })) })) },
				} });
			}
			if (op === "platform") return reply(id, signedIn ? { status: scene === "nosocial" ? 503 : 200, body: scene === "nosocial" ? { error: "Друзья и кланы появятся после обновления сервера." } : social } : { status: 401, body: {} });
			if (op === "lobbies") return reply(id, [{ code: "7F3A91C2", gameId: "lotomal", title: "Lotomal" }, { code: "B04D22E1", gameId: "lotomal", title: "Lotomal" }, { code: "19C0FFEE", gameId: "showbase.test-game", title: "Счётчик" }]);
			if (op === "copy") return reply(id, null);
			if (op === "acquire") { model.account.library = [...new Set([...model.account.library, args.gameId])]; push(); }
			if (op === "broker" && args.cmd === "start") { model.runtime.running = true; model.runtime.rehearsal = args.rehearsal === true; push(); }
			if (op === "broker" && args.cmd === "clear-rooms") { model.runtime.past = { count: 0, bytes: 0, days: 30 }; push(); }
			if (op === "broker" && args.cmd === "select") {
				const game = catalog.find((g) => g.id === args.value);
				// Sizes as the Host reports them: Lotomal's files, the quiz with the SIGame engine.
				const bytes = { lotomal: 89000, "quiz-board": 39800000 }[args.value];
				Object.assign(model.runtime, { gameId: args.value, gameTitle: game?.title ?? "Счётчик", summary: game?.description ?? "Проверочная игра.", category: game?.category ?? "Тест", version: game?.version || "0.1.0", bytes });
				push();
			}
			reply(id, null);
		},
	} };
})();
