// Showbase transport for the original Lotomal pages.
// The pages keep calling labFetch() and labSocket(); both travel to the organizer's Host inside one
// Showbase room connection: the relay on the site, the local screen on the organizer's computer.
(() => {
	const relay = "__SHOWBASE_RELAY__";
	const local = "__SHOWBASE_LOCAL__";
	const params = new URLSearchParams(location.search);
	const room = (params.get("room") || "").toUpperCase();
	// In Showbase the lobby is known by its room code: the same code works on the site's «Войти по коду».
	if (/^[A-F0-9]{8}$/.test(room)) window.sbRoomCode = room;
	const folders = { "quiz-board": "/quiz/", "wheel-show": "/wheel/", "poker-table": "/poker/" };
	const roles = { player: "Игрок", owner: "Ведущий", admin: "Оператор", overlay: "Сцена OBS" };
	const role = Object.hasOwn(roles, params.get("role")) ? params.get("role") : "player";
	const page = location.pathname.endsWith("admin.html")
		? "admin"
		: location.pathname.endsWith("overlay.html")
			? "overlay"
			: "game";
	const inviteKey = `showbase/invite/${room}/${role}`;
	const fragment = location.hash.slice(1);
	if (/^[a-f0-9]{64}$/.test(fragment)) {
		sessionStorage.setItem(inviteKey, fragment);
		history.replaceState(null, "", location.pathname + location.search);
	}
	// «Открыть экран ведущего» once more: the previous link no longer works, so the window brings a fresh one.
	addEventListener("hashchange", () => {
		const fresh = location.hash.slice(1);
		if (!/^[a-f0-9]{64}$/.test(fresh)) return;
		history.replaceState(null, "", location.pathname + location.search);
		if (online) return;
		sessionStorage.setItem(inviteKey, fresh);
		location.reload();
	});
	const key = `showbase/${room}/${role}`;
	const hex = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), (n) => n.toString(16).padStart(2, "0")).join("");
	let saved;
	try {
		saved = JSON.parse(sessionStorage.getItem(key) || "null");
	} catch {}
	if (!saved || !/^[a-f0-9]{64}$/.test(saved.proof)) saved = { proof: hex(), joined: false };
	const save = () => sessionStorage.setItem(key, JSON.stringify(saved));

	// ---- connection state ----
	let ws;
	let rtc;
	// A direct channel that keeps breaking is worse than the server: after two short lives this tab stays on the server.
	// A direct channel that died young counts against the direct way only if the server still answered: then the next
	// attempt gets in at once. When the organizer's program restarts or the whole network is gone, the way is not to blame.
	let shaky = 0;
	let suspect = false;
	// Some providers let a connection to a foreign server carry a few kilobytes, and then it goes silent without closing.
	// After one such line this tab takes short ones that change in time (thin-line.ts), also after a reload.
	const frozenKey = "showbase/short-lines";
	let frozen = Number(sessionStorage.getItem(frozenKey)) > Date.now();
	function remember(short) {
		frozen = short;
		sessionStorage.setItem(frozenKey, String(short ? Date.now() + 1800000 : 0));
	}
	let Thin;
	let thinWaited = false;
	// This tab has gone back to ordinary lines once. If that was a mistake, it does not try again.
	let cured = false;
	const thinLoaded = local ? Promise.resolve() : import("/thin-line.js").then((m) => { Thin = m.ThinLine; }, () => {});
	// When this page began to look for the lobby.
	const opened = performance.now();
	let online = false;
	let ready = false;
	let stopped = false;
	let attempt = 0;
	let seq = 0;
	let probe;
	let waiters = [];
	const pending = new Map();
	const channels = new Map();
	const assembling = new Map();
	let account;
	let signedOut = false;
	// Only a missing session asks the player to sign in. A busy or not yet updated site lets them play on.
	// Asks the site for the player's ticket. The answer is how many milliseconds to wait before the next question.
	async function askTicket() {
		try {
			const response = await fetch("/api/play-ticket", {
				method: "POST",
				credentials: "same-origin",
				referrerPolicy: "same-origin",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ room }),
				signal: AbortSignal.timeout(10000),
			});
			if (response.ok) account = await response.json();
			signedOut = response.status === 401;
			if (response.ok || (response.status < 500 && response.status !== 429)) return undefined;
			return Math.min(Number(response.headers.get("Retry-After")) || 0, 60) * 1000;
		} catch {
			return 0;
		}
	}
	// A busy site keeps nobody at the door: after the first answer the player comes in, and the profile follows.
	const accountReady = (async () => {
		if (local || role !== "player") return;
		const pause = await askTicket();
		if (pause !== undefined) void askAgain(pause);
	})();
	async function askAgain(pause) {
		for (let n = 0, next = pause; next !== undefined && !stopped; n++) {
			// A whole hall was refused at the same moment: everybody comes back at a moment of their own.
			await new Promise((resolve) => setTimeout(resolve, Math.max(next, Math.min(60000, 2000 * 2 ** n)) * (1 + Math.random() / 2)));
			next = await askTicket();
			if (next !== undefined && n === 1) tell("Профиль пока не подключился: сайт занят. Играйте, он подключится сам.");
			if (next === undefined && n > 1) tell(account ? "Профиль подключён: победы этой игры попадут в него." : "Профиль не подключился. Чтобы победы сохранялись, войдите через Twitch на сайте и откройте ссылку снова.");
		}
		if (online) identify();
	}
	function identify() {
		if (account?.ticket) command({ op: "identify", ticket: account.ticket, ...(account.person ? { person: account.person } : {}), name: account.name, avatar: account.avatar });
	}
	/** A short word about the profile. It never covers a notice about the connection. */
	function tell(text) {
		if (!online) return;
		notice(text, false);
		setTimeout(() => {
			if (box?.textContent === text) hideNotice();
		}, 5000);
	}

	// The Host and the relay close a browser that sends more than 20 frames in a second. Every path shares one
	// budget: at most 6 at once and 12 a second, so a burst on page load or after a reconnect stays under it.
	const queue = [];
	const burst = 6;
	let tokens = burst;
	let refill;
	function flush() {
		// A direct channel to the organizer's computer carries everything once it is open. The Host takes nothing
		// before the page is in the room.
		const direct = online && rtc?.open() === true;
		const socket = online && !direct && (!rtc || rtc.path === "relay") && ws?.readyState === WebSocket.OPEN;
		while (queue.length && tokens >= 1 && (direct || socket)) {
			tokens--;
			if (direct) rtc.send(queue.shift());
			else ws.send(queue.shift());
		}
		if (!refill && (queue.length || tokens < burst))
			refill = setInterval(() => {
				tokens = Math.min(burst, tokens + 1.2);
				flush();
				if (!queue.length && tokens >= burst) {
					clearInterval(refill);
					refill = undefined;
				}
			}, 100);
	}
	function post(text) {
		queue.push(text);
		flush();
	}
	function command(payload) {
		post(JSON.stringify({ v: 1, type: "command", room, id: crypto.randomUUID(), kind: "app", payload, expectedRevision: 0 }));
	}
	function whenReady(ms = 10000) {
		if (ready) return Promise.resolve(true);
		return new Promise((resolve) => {
			const done = (ok) => {
				clearTimeout(timer);
				waiters = waiters.filter((w) => w !== done);
				resolve(ok);
			};
			const timer = setTimeout(() => done(false), ms);
			waiters.push(done);
		});
	}
	function becomeReady() {
		ready = true;
		for (const w of waiters.slice()) w(true);
	}

	// ---- messages from the Host ----
	function onApp(body) {
		// This seat belongs to another account (sign-out and sign-in in this tab): start a seat of our own.
		if (body.refused) return fail(body.refused);
		if (body.seatTaken) {
			stopped = true;
			sessionStorage.removeItem(key);
			location.reload();
			return;
		}
		// Two seats of one account became one player: a page that already knows its number asks for the new one.
		if (body.moved) {
			if (answered) location.reload();
			return;
		}
		if (body.hello) return lobbyChanged(body.hello.lobby);
		if ("lobby" in body) return lobbyChanged(body.lobby);
		if (typeof body.res === "string") {
			answered = true;
			const request = pending.get(body.res);
			if (request) {
				pending.delete(body.res);
				request(body);
			}
			return;
		}
		const socket = channels.get(body.ch);
		if (!socket) return;
		if (body.closed) return socket.drop();
		socket.receive(body.m);
	}
	/** The page has read something from the Host: its player number may be old after a change. */
	let answered = false;
	/** The lobby this page has seen last; null: it came when there was none. */
	let seen;
	function lobbyChanged(lobby) {
		const url = new URL(location.href);
		if (page === "game") {
			// The original page opens a lobby from its ?join= code; members simply return to it.
			if (!lobby) {
				seen ??= null;
				return;
			}
			url.searchParams.set("join", lobby.code);
			history.replaceState(null, "", url.href);
			// The organizer opened a new lobby instead of the old one, perhaps while this page was away: a player goes
			// there and gets a new number. The page has forgotten the closed lobby by now, so it is remembered here.
			const replaced = seen !== undefined && seen !== lobby.id;
			seen = lobby.id;
			if (replaced && role === "player") location.reload();
			return;
		}
		if (page === "game" || !lobby || url.searchParams.get("lobbyId") === lobby.id) return;
		url.searchParams.set("lobbyId", lobby.id);
		history.replaceState(null, "", url.href);
		location.reload();
	}
	function receive(text) {
		let m;
		try {
			m = JSON.parse(text);
		} catch {
			return;
		}
		if (!m || m.v !== 1) return;
		switch (m.type) {
			case "grant":
				ws.send(JSON.stringify({ v: 1, type: "grant", token: m.token }));
				return;
			case "pong":
				if (probe && m.id === probe.id) probe = undefined;
				return;
			case "snapshot":
				// A code typed on the site may belong to another game of the organizer: its own pages take over. They read the
				// session from the same key of this tab, so the person keeps the one seat this page has just taken
				// instead of leaving it held for 45 s and coming back as a viewer «Имя 2».
				if (Object.hasOwn(folders, m.game)) {
					stopped = true;
					saved.joined = true;
					delete saved.invite;
					sessionStorage.removeItem(inviteKey);
					save();
					const target = new URL(folders[m.game] + (page === "overlay" ? "overlay.html" : (page === "admin" || role === "owner") && m.game !== "poker-table" ? "host.html" : ""), location.origin);
					target.searchParams.set("room", room);
					if (role !== "player") target.searchParams.set("role", role);
					location.replace(target.href);
					return;
				}
				if (!online) joined();
				return;
			case "delta":
				if (!online) joined();
				return;
			case "app":
				return onApp(m);
			case "app-part": {
				const parts = assembling.get(m.id) || [];
				parts[m.i] = m.s;
				assembling.set(m.id, parts);
				if (parts.filter((x) => typeof x === "string").length === m.n) {
					assembling.delete(m.id);
					try {
						const body = JSON.parse(parts.join(""));
						if (body?.type === "app") onApp(body);
					} catch {}
				}
				return;
			}
			case "reject":
				if (m.id || m.code === "RTC_RECONNECT") return;
				// The organizer allows a reserve: the next attempt goes through the Showbase server.
				if (m.code === "RTC_FALLBACK") return;
				return fail(m.code);
		}
	}
	async function joined() {
		online = true;
		if (suspect) shaky++;
		suspect = false;
		attempt = lostAt = 0;
		refusals = 0;
		saved.joined = true;
		delete saved.invite;
		sessionStorage.removeItem(inviteKey);
		save();
		hideNotice();
		await accountReady;
		identify();
		becomeReady();
	}
	const messages = {
		FORBIDDEN: "Ссылка устарела или уже использована. Попросите ведущего прислать новую.",
		UNAUTHENTICATED: "Ссылка устарела. Попросите ведущего прислать новую.",
		ROOM_NOT_FOUND: "Лобби закрыто. Если ведущий откроет новое, он пришлёт новую ссылку.",
		ROOM_FULL: "Лобби заполнено.",
		NO_SPECTATORS: "В Лотомаль играют все, кто в комнате: смотрите игру на стриме ведущего или войдите по ссылке игрока.",
		ROOM_LIMIT: "Лобби заполнено.",
		REPLACED: "Игра открыта в другой вкладке.",
		RATE_LIMITED: "Слишком много действий подряд. Подключаемся снова…",
		HOST_OFFLINE: "Ведущий сейчас не в сети. Ждём, когда лобби снова появится…",
		DIRECT_UNAVAILABLE: "Не получилось подключиться к компьютеру ведущего. Выключите VPN, если он включён, или зайдите с другого интернета: с Wi-Fi вместо мобильного или наоборот.",
	};
	// Why the next attempt is needed, in words, for the moment the connection closes.
	let cause = "";
	let refusals = 0;
	function fail(code) {
		// Somebody who already plays is never turned away by a network: it may come back, and the seat waits.
		// A newcomer reads the advice at once and gets a second attempt by itself.
		const away = code === "DIRECT_UNAVAILABLE" && saved.joined;
		const again = code === "DIRECT_UNAVAILABLE" && (++refusals < 2 || away);
		if (away && refusals > 1) cause = "Сеть не пускает к компьютеру ведущего. Выключите VPN или смените интернет: игра продолжится сама.";
		// The seat was here a moment ago: the link is fine, the organizer has let the person go.
		else if (code === "FORBIDDEN" && saved.joined && role !== "owner" && role !== "overlay") cause = "Ведущий убрал вас из лобби.";
		else if (!away) cause = (messages[code] || "Не удалось подключиться к лобби.") + (again ? " Пробуем ещё раз…" : "");
		// A lobby that has just been opened may still be on its way to the server: it is asked for again.
		if (!again && !["HOST_OFFLINE", "ROOM_NOT_FOUND", "RATE_LIMITED"].includes(code)) {
			stopped = true;
			notice(cause, false);
			if (code === "DIRECT_UNAVAILABLE" || code === "ROOM_FULL")
				dialog(cause, "Попробовать ещё раз").then((again) => {
					if (again) location.reload();
				});
		}
		hangUp?.();
	}
	// Closes the connection of the moment; the next attempt follows unless the page has stopped.
	let hangUp;

	// ---- a direct channel to the organizer's computer ----
	// Signaling goes over the room WebSocket; once the ordered Data Channel opens, game frames use it
	// and the WebSocket to the Showbase server closes. Traffic then flows between the player and the organizer.
	// How long a silent channel is waited for. A phone between two masts or a computer that is busy for a moment says
	// "disconnected" after about six seconds, and mostly the same channel goes on right after it: nothing is lost then.
	const patience = 4000;
	class DirectChannel {
		constructor(socket, receive, lost) {
			this.socket = socket;
			this.receive = receive;
			this.lost = lost;
			this.ended = false;
			this.released = false;
			// The Host was told that this page listens to the direct channel from now on.
			this.asked = false;
			this.since = 0;
			// relay, connecting, moving, direct, turn
			this.path = "relay";
		}
		open() {
			return this.dc?.readyState === "open" && (this.path === "direct" || this.path === "turn");
		}
		async answer(sdp, stun, rendezvous, turn) {
			try {
				if (
					this.pc ||
					(rendezvous !== undefined && (typeof rendezvous !== "string" || !/^[a-f0-9]{64}$/.test(rendezvous))) ||
					sdp.length > 12000 ||
					(stun !== undefined && (typeof stun !== "string" || !/^stun:[a-z0-9.-]+:\d+$/i.test(stun)))
				)
					throw Error();
				const servers = stun ? [{ urls: stun }] : [];
				let relayOnly = false;
				if (turn !== undefined) {
					if (
						!turn ||
						typeof turn !== "object" ||
						typeof turn.urls !== "string" ||
						!/^turn:[a-z0-9.-]+:[0-9]{1,5}\?transport=udp$/i.test(turn.urls) ||
						typeof turn.username !== "string" ||
						turn.username.length > 128 ||
						typeof turn.credential !== "string" ||
						turn.credential.length > 128 ||
						typeof turn.only !== "boolean"
					)
						throw Error();
					servers.push({ urls: turn.urls, username: turn.username, credential: turn.credential });
					relayOnly = turn.only;
				}
				const pc = new RTCPeerConnection({ iceServers: servers, iceTransportPolicy: relayOnly ? "relay" : "all" });
				this.pc = pc;
				pc.ondatachannel = (event) => {
					const dc = event.channel;
					if (this.dc || dc.label !== "showbase-v1" || !dc.ordered || dc.maxPacketLifeTime !== null || dc.maxRetransmits !== null)
						return this.fail();
					this.dc = dc;
					dc.onmessage = (m) => {
						if (typeof m.data !== "string" || m.data.length > 16384) return this.fail();
						this.receive(m.data);
					};
					dc.onclose = () => this.fail();
					dc.onerror = () => this.fail();
				};
				pc.onconnectionstatechange = () => {
					const state = pc.connectionState;
					if (state === "failed") this.fail();
					else if (state === "disconnected") this.silence ??= setTimeout(() => this.fail(), patience);
					else if (state === "connected") {
						clearTimeout(this.silence);
						this.silence = undefined;
					}
				};
				await pc.setRemoteDescription({ type: "offer", sdp });
				await pc.setLocalDescription(await pc.createAnswer());
				let submitted = false;
				const submit = (enough = false) => {
					if (this.ended || submitted || (!enough && pc.iceGatheringState !== "complete")) return;
					submitted = true;
					const body = JSON.stringify({ v: 1, type: "signal", answer: pc.localDescription?.sdp });
					if (!rendezvous) return this.socket.send(body);
					const url = new URL("/api/rendezvous/answer", this.socket.url);
					url.protocol = url.protocol === "wss:" ? "https:" : "http:";
					fetch(url, {
						method: "POST",
						redirect: "error",
						credentials: "omit",
						referrerPolicy: "no-referrer",
						headers: { "Content-Type": "application/json", Authorization: `Bearer ${rendezvous}` },
						body,
						signal: AbortSignal.timeout(5000),
					}).catch(() => {});
				};
				pc.onicegatheringstatechange = () => submit();
				// An address that never answers must not eat the whole attempt (apps/host-cli/rtc.ts).
				setTimeout(submit, 3000, true);
				submit();
			} catch {
				this.fail();
			}
		}
		send(text) {
			if (this.dc?.readyState !== "open") return false;
			if (this.dc.bufferedAmount > 262144) {
				this.fail();
				return true;
			}
			try {
				this.dc.send(text);
			} catch {
				this.fail();
			}
			return true;
		}
		fail() {
			if (this.ended) return;
			this.close();
			if (this.path === "connecting") {
				// A Host before 0.7 gives the game only over the direct channel and waits for this word.
				if (this.socket.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify({ v: 1, type: "signal", failed: true }));
			} else if (this.path === "relay" || (this.path === "moving" && !this.asked)) {
				// The game goes on through the server.
				this.path = "relay";
				flush();
			} else this.lost();
		}
		close() {
			this.ended = true;
			clearTimeout(this.silence);
			this.pc?.close();
		}
	}

	// ---- the room connection ----
	// A phone was unlocked or changed its network: the old line is often dead, and the page asks at once instead of
	// waiting for its timer.
	let check;
	let retry;
	/** Since when the lobby has been out of reach; 0 while the page is in it. */
	let lostAt = 0;
	// Every attempt costs the free server, so a lobby that has been away for long is asked less often. An opened tab,
	// an unlocked phone and a new network ask at once (`nudge`).
	function pause() {
		const quick = Math.min(5000, 250 * 2 ** Math.min(attempt++, 5)) + Math.random() * 300;
		lostAt ||= performance.now();
		const away = performance.now() - lostAt;
		if (local || away < 60000) return quick;
		return (away < 300000 ? 20000 : away < 900000 ? 60000 : 300000) * (0.8 + Math.random() * 0.4);
	}
	/** A hidden tab of a lobby that left long ago waits for its reader. */
	const asleep = () => !local && document.hidden && lostAt > 0 && performance.now() - lostAt > 900000;
	function nudge() {
		if (stopped || document.hidden) return;
		if (online) return check?.();
		if (retry === undefined) return check?.();
		clearTimeout(retry);
		retry = undefined;
		attempt = lostAt = 0;
		connect();
	}
	addEventListener("online", nudge);
	document.addEventListener("visibilitychange", nudge);
	navigator.connection?.addEventListener?.("change", nudge);
	function connect() {
		retry = undefined;
		if (stopped) return;
		if (asleep()) {
			retry = setTimeout(connect, 300000);
			return;
		}
		if (frozen && Number(sessionStorage.getItem(frozenKey)) <= Date.now()) frozen = false;
		// Without the short lines the page goes on as before.
		if (frozen && !Thin && !thinWaited) {
			thinWaited = true;
			void Promise.race([thinLoaded, new Promise((resolve) => setTimeout(resolve, 4000))]).then(connect);
			return;
		}
		if (!/^[A-F0-9]{8}$/.test(room)) return notice("В ссылке нет кода лобби. Откройте ссылку от ведущего.", false);
		const target = new URL("/room", relay);
		if (target.hostname.endsWith(".workers.dev")) target.searchParams.set("room", room);
		const thin = frozen && Boolean(Thin);
		const socket = thin ? new Thin(target) : new WebSocket(target);
		ws = socket;
		let healthy = false;
		if (thin && !cured)
			socket.onhealthy = () => {
				cured = healthy = true;
				remember(false);
			};
		let finished = false;
		let releaseOffered = false;
		const move = { to: "direct", after: "", held: [] };
		// When the server was asked and has not answered yet. A hidden tab wakes up once a minute, so time since the last
		// frame says nothing about the line.
		let unanswered = 0;
		let beats = 0;
		let frames = 0;
		let bytes = 0;
		let ticked = performance.now();
		// How many half-seconds the page has lived through since the question. One that stood still itself, on a busy phone
		// or in a hidden tab, has not heard the answer either and blames nobody.
		let lived = 0;
		let living;
		// The server answers this word by itself: a page that only watches costs it nothing.
		const ask = () => {
			if (socket.readyState !== WebSocket.OPEN) return;
			if (!unanswered) {
				unanswered = performance.now();
				living = setInterval(() => lived++, 500);
			}
			socket.send("showbase:keepalive");
		};
		const answered = () => {
			unanswered = lived = 0;
			clearInterval(living);
		};
		// Pages on the organizer's computer use the local screen; everyone else is offered a direct channel.
		const channel =
			local || typeof RTCPeerConnection !== "function"
				? undefined
				: new DirectChannel(
						socket,
						(text) => frame(text, true),
						() => {
							suspect = performance.now() - channel.since < 60000;
							if (!suspect) shaky = 0;
							disconnect();
						},
					);
		rtc = channel;
		// Without a network the browser keeps a closing socket for minutes: the page does not wait for its word.
		const disconnect = () => {
			end();
			socket.close();
		};
		hangUp = disconnect;
		// The game goes through the server now, or is about to.
		const served = () => !local && (!channel || channel.path === "relay" || channel.path === "moving");
		// The line went silent by itself: the server does not answer either. One that has carried a lot was an ordinary one.
		const silent = () => {
			if (!thin && served() && lived >= 7 && frames > 0 && frames <= 60 && bytes <= 65536) remember(true);
			disconnect();
		};
		// The first attempt is short: it often starts while the network is still away. A slow line gets more time next.
		const began = performance.now();
		const timeout = setTimeout(
			() => {
				if (!online && channel?.path !== "connecting") silent();
			},
			attempt > 1 ? 16000 : 8000,
		);
		const asking = setTimeout(() => {
			if (!online && served()) ask();
		}, 2500);
		const longest = setTimeout(() => {
			if (!online) disconnect();
		}, 16000);
		// A call made while the network was away is repeated by the system ever more rarely: a new one gets through sooner.
		// Some calls are more patient, for a network that really is slow.
		const dialing = setTimeout(() => {
			if (socket.readyState === WebSocket.CONNECTING) disconnect();
		}, attempt % 6 ? (attempt % 3 ? 6000 : 9000) : 16000);
		check = () => {
			if (finished) return;
			if (!online) {
				if (channel?.path === "connecting") return;
				// An attempt that has just begun may belong to the new network already.
				if (performance.now() - began < 1500) return void setTimeout(() => check?.(), 1500);
				attempt = 0;
				return disconnect();
			}
			if (!probe) {
				probe = { id: crypto.randomUUID(), at: performance.now() };
				post(JSON.stringify({ v: 1, type: "ping", id: probe.id }));
			}
			const { id } = probe;
			setTimeout(() => {
				if (probe?.id === id) disconnect();
			}, 4000);
		};
		const pinger = setInterval(() => {
			// After a sleep the old line is dead whatever the network is.
			const dead = performance.now() - ticked > 9000 ? disconnect : silent;
			ticked = performance.now();
			if (online && probe && performance.now() - probe.at > 12000) return dead();
			if (healthy && online && !queue.length && !pending.size) return disconnect();
			if (served() && socket.readyState === WebSocket.OPEN) {
				if (unanswered && performance.now() - unanswered > 12000) return dead();
				ask();
				if (beats++ % 6) return;
			}
			if (!online || probe) return;
			probe = { id: crypto.randomUUID(), at: performance.now() };
			post(JSON.stringify({ v: 1, type: "ping", id: probe.id }));
		}, 5000);
		socket.onopen = () => {
			if (!saved.joined) saved.invite = sessionStorage.getItem(inviteKey) || undefined;
			socket.send(
				JSON.stringify({
					v: 1,
					type: "join",
					room,
					role,
					name: saved.name || roles[role],
					proof: saved.proof,
					resume: saved.joined,
					delta: true,
					...(channel ? { rtc: true } : {}),
					...(socket.line ? { line: socket.line } : {}),
					...(channel && shaky + Number(suspect) >= 2 ? { fallback: true } : {}),
					...(saved.invite ? { invite: saved.invite } : {}),
				}),
			);
		};
		socket.onmessage = (event) => {
			answered();
			frames++;
			bytes += event.data.length;
			if (frozen && !thin && (frames > 60 || bytes > 65536)) remember(false);
			if (event.data !== "showbase:alive") frame(event.data, false);
		};
		socket.onclose = () => {
			if (!channel?.released) end();
		};
		function frame(text, direct) {
			if (finished) return;
			let wire;
			try {
				wire = JSON.parse(text);
			} catch {
				return;
			}
			if (!wire || wire.v !== 1) return;
			if (channel && !direct && wire.type === "rtc-offer" && typeof wire.sdp === "string") {
				// Whoever already plays through the server goes on playing while the direct channel is looked for.
				if (!online) channel.path = "connecting";
				channel.answer(wire.sdp, wire.stun, wire.rendezvous, wire.turn);
				return;
			}
			if (channel && direct && wire.type === "path" && (wire.path === "direct" || wire.path === "turn")) {
				channel.since = performance.now();
				if (online) {
					// Our own frames wait. Once the Host answers this ping, it has read everything sent through the server.
					channel.path = "moving";
					move.to = wire.path;
					move.after = crypto.randomUUID();
					socket.send(JSON.stringify({ v: 1, type: "ping", id: move.after }));
					ask();
					// The game stands still until the server has said its last word. A frozen line never says it.
					setTimeout(() => {
						if (!finished && channel.path === "moving") silent();
					}, 8000);
					return;
				}
				channel.path = wire.path;
				releaseOffered = wire.path === "direct" && wire.releaseSignaling === true;
				flush();
				return;
			}
			if (channel?.path === "moving") {
				if (!direct && wire.type === "pong" && wire.id === move.after) {
					channel.asked = channel.send(JSON.stringify({ v: 1, type: "release-signaling" }));
					return;
				}
				if (!direct && wire.type === "moved") {
					// Nothing more comes through the server: read what the direct channel has brought meanwhile.
					channel.path = move.to;
					if (move.to === "direct") {
						channel.released = true;
						socket.close(1000);
					}
					for (const held of move.held.splice(0)) frame(held, true);
					flush();
					return;
				}
				if (direct) {
					move.held.push(text);
					return;
				}
			}
			if (channel && direct && wire.type === "signaling-released") {
				// After a move this answer may come later than the last word of the server; only an older Host waits for it.
				if (releaseOffered && online) {
					channel.released = true;
					socket.close(1000);
				}
				return;
			}
			const first = !online;
			receive(text);
			if (first && online && direct && releaseOffered) channel.send(JSON.stringify({ v: 1, type: "release-signaling" }));
		}
		function end() {
			if (finished) return;
			finished = true;
			channel?.close();
			clearTimeout(timeout);
			clearTimeout(longest);
			clearTimeout(asking);
			clearInterval(living);
			clearTimeout(dialing);
			clearInterval(pinger);
			if (ws !== socket) return;
			if (!online) suspect = false;
			// Where no direct channel is possible either, the server is still better than nothing.
			online = false;
			ready = false;
			probe = undefined;
			queue.length = 0;
			for (const request of pending.values()) request({ status: 503, body: { type: "error", code: "network", message: "Нет связи с ведущим" } });
			pending.clear();
			for (const open of [...channels.values()]) open.drop();
			if (stopped) return;
			if (saved.joined || cause) notice(cause || "Связь с ведущим прервалась. Подключаемся снова…", true);
			// The server does not say why it did not open the line: the browser keeps that from the page.
			else if (performance.now() - opened > 15000) notice("Пока не получается войти. Возможно, лобби уже закрыто или сеть не пускает к серверу Showbase. Пробуем ещё…", true);
			cause = "";
			retry = setTimeout(connect, pause());
		}
	}

	// ---- what the original pages call ----
	window.labFetch = async (path, options = {}) => {
		const url = new URL(path, location.origin);
		if (url.origin !== location.origin || !url.pathname.startsWith("/api/")) throw Error("Только Showbase Host");
		const method = (options.method || "GET").toUpperCase();
		if (method === "DELETE" && url.pathname === "/api/session") {
			// Signing out ends this seat in the tab: the next account in it starts a seat of its own.
			stopped = true;
			sessionStorage.removeItem(key);
			sessionStorage.removeItem(inviteKey);
			if (!local)
				await fetch("/api/logout", {
					method: "POST",
					credentials: "same-origin",
					referrerPolicy: "same-origin",
					headers: { "Content-Type": "application/json" },
					body: "{}",
				}).catch(() => {});
			return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
		}
		let body;
		if (typeof options.body === "string" && options.body) body = JSON.parse(options.body);
		// What a page reads once at its start waits for the lobby as long as it takes: the link may be opened before
		// the organizer comes, and the line may break in the first second.
		const patient = method === "GET" && !options.signal && ["/api/session", "/api/join-info", "/api/loto"].includes(url.pathname);
		const broken = (r) => r === undefined || (r.status === 503 && r.body?.code === "network");
		let reply;
		do {
			if (!(await whenReady())) {
				if (patient && !stopped) continue;
				throw TypeError("Нет связи с ведущим");
			}
			reply = await ask().catch((error) => {
				if (!patient || stopped) throw error;
			});
		} while (patient && !stopped && broken(reply));
		if (!reply) throw TypeError("Нет связи с ведущим");
		return new Response(JSON.stringify(reply.body ?? {}), {
			status: reply.status || 200,
			headers: { "Content-Type": "application/json" },
		});
		function ask() {
			const id = "h" + seq++;
			return new Promise((resolve, reject) => {
				const timer = setTimeout(() => {
					pending.delete(id);
					reject(TypeError("Нет ответа от ведущего"));
				}, 10000);
				options.signal?.addEventListener("abort", () => {
					clearTimeout(timer);
					pending.delete(id);
					reject(new DOMException("Aborted", "AbortError"));
				});
				pending.set(id, (value) => {
					clearTimeout(timer);
					resolve(value);
				});
				command({ op: "http", id, method, path: url.pathname + url.search, ...(body === undefined ? {} : { body }) });
			});
		}
	};
	window.labSocket = async () => {
		const ch = "c" + seq++;
		const socket = {
			readyState: 0,
			onopen: null,
			onmessage: null,
			onclose: null,
			onerror: null,
			send(text) {
				if (socket.readyState !== 1) throw new DOMException("Socket is not open", "InvalidStateError");
				command({ op: "send", ch, m: JSON.parse(text) });
			},
			close() {
				if (socket.readyState === 3) return;
				if (socket.readyState === 1 && online) command({ op: "close", ch });
				socket.drop();
			},
			receive(m) {
				if (socket.readyState === 1) socket.onmessage?.({ data: JSON.stringify(m) });
			},
			drop() {
				if (socket.readyState === 3) return;
				socket.readyState = 3;
				channels.delete(ch);
				setTimeout(() => socket.onclose?.({ code: 1006 }), 0);
			},
		};
		channels.set(ch, socket);
		// The page assigns its handlers after this promise resolves: open on a later task, like a WebSocket.
		// The operator's panel and the OBS scene wait for the room right here: given up on, they would ask again up to
		// 15 seconds later and meanwhile show the previous round.
		whenReady(page === "game" ? 2400 : 60000).then((ok) =>
			setTimeout(() => {
				if (socket.readyState !== 0) return;
				if (!ok || !online) return socket.drop();
				command({ op: "open", ch });
				socket.readyState = 1;
				socket.onopen?.({});
			}, 0),
		);
		return socket;
	};

	// ---- notices and the first choice of a player on the site ----
	let box;
	function notice(text, busy) {
		// The viewers of the stream have nothing to do with a line that is being looked for; the organizer's window tells of it.
		if (role === "overlay" && busy) return hideNotice();
		if (!document.body) return document.addEventListener("DOMContentLoaded", () => notice(text, busy), { once: true });
		box ??= document.body.appendChild(Object.assign(document.createElement("div"), { className: "sb-notice" }));
		box.textContent = text;
		box.dataset.busy = String(Boolean(busy));
		box.hidden = false;
	}
	function hideNotice() {
		if (box) box.hidden = true;
	}
	// Lotomal's own confirmation and message windows instead of the browser's system dialogs.
	function dialog(text, action, cancel) {
		return new Promise((resolve) => {
			const show = () => {
				const layer = document.createElement("div");
				layer.className = "sb-gate sb-dialog";
				const section = document.createElement("section");
				section.setAttribute("role", "alertdialog");
				section.setAttribute("aria-modal", "true");
				const message = document.createElement("p");
				message.textContent = text;
				const buttons = document.createElement("div");
				buttons.className = "sb-dialog-actions";
				const finish = (value) => {
					layer.remove();
					document.removeEventListener("keydown", key, true);
					resolve(value);
				};
				const key = (event) => {
					if (event.key === "Escape") {
						event.preventDefault();
						finish(false);
					}
				};
				if (cancel) {
					const no = Object.assign(document.createElement("button"), { type: "button", textContent: cancel });
					no.onclick = () => finish(false);
					buttons.append(no);
				}
				const yes = Object.assign(document.createElement("button"), { type: "button", className: "sb-primary", textContent: action });
				yes.onclick = () => finish(true);
				buttons.append(yes);
				section.append(message, buttons);
				layer.append(section);
				layer.addEventListener("click", (event) => {
					if (event.target === layer) finish(false);
				});
				document.addEventListener("keydown", key, true);
				document.body.append(layer);
				yes.focus();
			};
			if (document.body) show();
			else document.addEventListener("DOMContentLoaded", show, { once: true });
		});
	}
	window.sbConfirm = (text, action = "Да") => dialog(String(text), action, "Отмена");
	window.alert = (text) => {
		void dialog(String(text ?? ""), "Понятно");
	};
	const style = document.createElement("style");
	style.textContent = `
.sb-notice{position:fixed;left:50%;bottom:20px;transform:translateX(-50%);z-index:2147483000;box-sizing:border-box;width:max-content;max-width:min(560px,calc(100vw - 32px));padding:12px 18px;border-radius:14px;background:#14121f;color:#fff;font:600 15px/1.35 system-ui,sans-serif;box-shadow:0 10px 30px rgba(0,0,0,.45);border:1px solid rgba(255,255,255,.14)}
.sb-notice[data-busy=true]::before{content:"";display:inline-block;width:10px;height:10px;margin-right:10px;border-radius:50%;background:#f5c542;animation:sb-pulse 1s infinite alternate}
@keyframes sb-pulse{to{opacity:.3}}
.sb-gate{position:fixed;inset:0;z-index:2147483001;display:grid;place-items:center;padding:16px;background:rgba(8,7,16,.78);backdrop-filter:blur(6px)}
.sb-gate section{width:min(420px,100%);padding:28px;border-radius:24px;background:#1c1830;color:#fff;font:15px/1.45 system-ui,sans-serif;box-shadow:0 20px 60px rgba(0,0,0,.5);border:1px solid rgba(255,255,255,.12);text-align:center}
.sb-gate img{width:64px;height:64px}
.sb-gate h2{margin:12px 0 8px;font-size:24px;line-height:1.15}
.sb-gate p{margin:0 0 20px;color:rgba(255,255,255,.75)}
.sb-gate a,.sb-gate button{display:flex;align-items:center;justify-content:center;gap:10px;width:100%;min-height:48px;margin-top:10px;border:0;border-radius:14px;font:700 16px system-ui,sans-serif;cursor:pointer;text-decoration:none}
.sb-gate a{background:#9146ff;color:#fff}
.sb-gate button{background:rgba(255,255,255,.1);color:#fff}
.sb-gate a:focus-visible,.sb-gate button:focus-visible{outline:3px solid #f5c542;outline-offset:2px}
.sb-gate svg{width:20px;height:20px;fill:currentColor}
.sb-dialog p{margin:0 0 18px;color:#fff;font-size:17px}
.sb-dialog-actions{display:flex;gap:10px}
.sb-dialog-actions button{flex:1;margin-top:0}
.sb-dialog-actions .sb-primary{background:#f5c542;color:#1c1830}`;
	document.head.append(style);
	/** Asked at the door, so that nobody signs in for a lobby that is over: the server's refusal, "" for an open lobby, nothing without an answer. */
	function askLobby() {
		return new Promise((resolve) => {
			const target = new URL("/room", relay);
			if (target.hostname.endsWith(".workers.dev")) target.searchParams.set("room", room);
			const socket = new WebSocket(target);
			const done = (answer) => {
				clearTimeout(timer);
				socket.onclose = null;
				socket.close();
				resolve(answer);
			};
			const timer = setTimeout(done, 6000);
			socket.onopen = () => socket.send(JSON.stringify({ v: 1, type: "join", room, role, name: roles[role], proof: hex(), resume: false }));
			socket.onmessage = (event) => {
				let said;
				try {
					said = JSON.parse(event.data);
				} catch {
					return;
				}
				// The grant is not used: nobody enters.
				if (said?.type === "reject" || said?.type === "grant") done(said.code || "");
			};
			socket.onclose = () => done();
		});
	}
	async function choose() {
		// Players join an internet lobby with their Twitch account only.
		if (local || role !== "player" || page !== "game" || !/^[A-F0-9]{8}$/.test(room)) return;
		await accountReady;
		if (account || !signedOut) return;
		await new Promise(() => {
			const show = () => {
				const gate = document.createElement("div");
				gate.className = "sb-gate";
				const back = encodeURIComponent(`/lotomal/?room=${room}`);
				gate.innerHTML = `<section role="dialog" aria-modal="true" aria-labelledby="sb-gate-title"><img src="/lotomal/lotomal-mark.svg" alt=""><h2 id="sb-gate-title">Лотомаль</h2><p>Играем по Twitch: войдите, и ведущий увидит ваш ник и аватар, а победы и достижения попадут в профиль Showbase.</p><a href="/api/twitch/start?returnTo=${back}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11.571 4.714h1.715v5.143H11.57zm4.715 0H18v5.143h-1.714zM6 0 1.714 4.286v15.428h5.143V24l4.286-4.286h3.428L22.286 12V0zm14.571 11.143-3.428 3.428h-3.429l-3 3v-3H6.857V1.714h13.714z"/></svg>Войти через Twitch</a></section>`;
				document.body.append(gate);
				gate.querySelector("a").focus();
				const title = gate.querySelector("h2"), text = gate.querySelector("p");
				const usual = [title.textContent, text.textContent];
				const away = {
					HOST_OFFLINE: ["Ведущий не в сети", "Можно войти заранее: игра откроется сама, когда ведущий вернётся."],
					ROOM_NOT_FOUND: ["Лобби закрыто", `Игра ${room} уже закончилась или в коде ошибка. Попросите у ведущего новую ссылку.`],
				};
				// The organizer may come later: the words change by themselves. A tab that nobody looks at asks nothing.
				void (async () => {
					for (let n = 0; gate.isConnected; n++) {
						if (document.hidden) await new Promise((seen) => document.addEventListener("visibilitychange", seen, { once: true }));
						const answer = await askLobby(), words = away[answer];
						if (words || answer !== undefined) [title.textContent, text.textContent] = words || usual;
						if (answer !== undefined && !words) return;
						await new Promise((next) => setTimeout(next, n < 40 ? 15000 : 60000));
					}
				})();
			};
			if (document.body) show();
			else document.addEventListener("DOMContentLoaded", show, { once: true });
		});
	}
	if (account === undefined && role === "player" && !local) saved.name ||= "Игрок";
	accountReady.then(() => {
		if (account?.name && !saved.joined) saved.name = account.name.slice(0, 40);
	});
	choose().then(connect);
})();
