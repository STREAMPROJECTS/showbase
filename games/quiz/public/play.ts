// The player's and spectator's screen: phone first, one big button.
import { openSession } from "./session.js";
import {
	act,
	avatar,
	board,
	byId,
	content,
	h,
	type Model,
	merge,
	modeNames,
	phaseLine,
	points,
	present,
	priceChoices,
	questionHead,
	rebuild,
	resultsList,
	revealBox,
	rulesBox,
	scoreboard,
	signed,
	statusBanner,
	timerBar,
	timers,
	toast,
	typeNames,
} from "./ui.js";

const session = openSession();
const model: Model = {};
const stage = byId("stage");
const dock = byId("dock");
const scores = byId("scores");
const me = byId("me");
const packName = byId("pack");
document.body.dataset.role = session.role;
byId("rules").replaceWith(rulesBox());
statusBanner(session);
timers(session);

let stageKey = "";
let dockKey = "";
let questionNode: HTMLElement | undefined;

const myId = () => model.me?.id;
const seated = () => Boolean(model.me?.seated);

function press() {
	void act(session, "press");
}

function answerForm(placeholder: string, sent?: string) {
	const input = h("input", {
		type: "text",
		maxlength: 120,
		autocomplete: "off",
		enterkeyhint: "send",
		placeholder,
		"data-keep": "answer",
		"aria-label": "Ваш ответ",
	});
	const form = h(
		"form",
		{ class: "answer" },
		input,
		h("button", {
			type: "submit",
			class: "primary",
			text: sent === undefined ? "Ответить" : "Изменить",
		}),
	);
	form.addEventListener("submit", async (event) => {
		event.preventDefault();
		const text = input.value.trim();
		if (!text) return input.focus();
		const ack = await act(session, "answer", { text });
		if (ack.ok) input.value = "";
	});
	setTimeout(() => {
		if (!document.activeElement || document.activeElement === document.body)
			input.focus();
	}, 0);
	return [
		form,
		sent !== undefined
			? h("p", {
					class: "sent",
					text: `Отправлено: «${sent}». Можно изменить, пока идёт время.`,
				})
			: null,
	];
}

function stakeForm(max: number, label: string, op: "stake" | "bid", min = 1) {
	const input = h("input", {
		type: "number",
		min,
		max,
		step: 1,
		inputmode: "numeric",
		"data-keep": op,
		"aria-label": label,
		placeholder: `${points(min)}–${points(max)}`,
	});
	const form = h(
		"form",
		{ class: "answer" },
		input,
		h("button", { type: "submit", class: "primary", text: label }),
	);
	form.addEventListener("submit", (event) => {
		event.preventDefault();
		const value = Math.round(Number(input.value));
		if (!Number.isFinite(value) || value < min || value > max)
			return toast(`Ставка от ${points(min)} до ${points(max)}.`, "error");
		void act(
			session,
			op,
			op === "stake" ? { value } : { kind: "raise", value },
		);
	});
	return form;
}

function controls(): (Node | string | null)[] {
	const view = model.view;
	const mine = model.me;
	if (!view || session.role !== "player" || !mine || view.paused) return [];
	const q = view.question;
	const id = mine.id;
	switch (view.phase) {
		case "reading":
		case "buzz": {
			if (q?.alone === id) return answerForm("Ответ можно написать сразу");
			if (q?.alone || view.mode === "hall" || !seated()) return [];
			if (q?.attempted.includes(id))
				return [
					h("p", {
						class: "quiet",
						text: "Вы уже отвечали. Болейте за остальных!",
					}),
				];
			const early = view.phase === "reading" && view.settings.falseStart;
			return [
				h("button", {
					type: "button",
					class: early ? "buzzer early" : "buzzer",
					text: early ? "Ждём…" : "Жми!",
					"aria-keyshortcuts": "Space",
					onclick: press,
				}),
				h("p", {
					class: "quiet hint",
					text: early
						? "Нажмёте раньше времени — кнопка заснёт на секунду."
						: "Пробел — тоже кнопка.",
				}),
			];
		}
		case "answering":
			return q?.answerer === id ? answerForm("Ваш ответ") : [];
		case "writing": {
			const final = Boolean(view.round?.final);
			const can =
				(view.mode === "hall" && !final) ||
				(q?.type === "forAll" && seated()) ||
				mine.stake !== undefined;
			if (!can)
				return [
					h("p", {
						class: "quiet",
						text: "В этом вопросе отвечают другие. Угадайте про себя!",
					}),
				];
			return answerForm("Ваш ответ", mine.answer);
		}
		case "bidding": {
			const bid = q?.bid;
			if (!bid || bid.turn !== id) return [];
			const out: (Node | null)[] = [];
			if (!bid.opened)
				out.push(
					h("button", {
						type: "button",
						class: "primary",
						text: `Номинал ${points(bid.nominal)}`,
						onclick: () => void act(session, "bid", { kind: "nominal" }),
					}),
				);
			else
				out.push(
					h("button", {
						type: "button",
						text: "Пас",
						onclick: () => void act(session, "bid", { kind: "pass" }),
					}),
				);
			const floor = bid.opened ? bid.stake + 1 : bid.nominal + 1;
			if (!bid.allIn && mine.score >= floor)
				out.push(stakeForm(mine.score, "Поднять", "bid", floor));
			if (mine.score > (bid.opened ? bid.stake : bid.nominal))
				out.push(
					h("button", {
						type: "button",
						class: "danger",
						text: `Ва-банк ${points(mine.score)}`,
						onclick: () => void act(session, "bid", { kind: "allin" }),
					}),
				);
			return [h("div", { class: "row-buttons" }, ...out)];
		}
		case "giving": {
			if (q?.giver !== id) return [];
			const list = view.table.filter(
				(p) =>
					q.selection !== "exceptCurrent" ||
					p.id !== id ||
					view.table.length === 1,
			);
			return [
				h(
					"div",
					{ class: "row-buttons" },
					...list.map((p) =>
						h(
							"button",
							{
								type: "button",
								onclick: () => void act(session, "give", { to: p.id }),
							},
							avatar(p),
							p.id === id ? "Себе" : p.name,
						),
					),
				),
			];
		}
		case "pricing":
			if (q?.receiver !== id || !q.priceSet) return [];
			return [
				h(
					"div",
					{ class: "row-buttons" },
					...priceChoices(q.priceSet).map((v) =>
						h("button", {
							type: "button",
							class: "primary",
							text: points(v),
							onclick: () => void act(session, "price", { value: v }),
						}),
					),
				),
			];
		case "staking":
			if (mine.stake !== undefined)
				return [
					h("p", {
						class: "sent",
						text: `Ваша ставка: ${points(mine.stake)}. Тсс!`,
					}),
				];
			if (mine.score <= 0)
				return [
					h("p", {
						class: "quiet",
						text: "Ставки делают игроки с плюсом. Смотрим и болеем!",
					}),
				];
			return [stakeForm(mine.score, "Поставить", "stake")];
		case "reveal":
			if (mine.right !== undefined)
				return [
					h("p", {
						class: mine.right ? "sent right" : "sent wrong",
						text: mine.right
							? `Верно! ${signed(mine.delta ?? 0)}`
							: `Мимо. ${signed(mine.delta ?? 0)}`,
					}),
				];
			return [];
		default:
			return [];
	}
}

function stageFor(): { key: string; build: () => Node[] } {
	const view = model.view as Readonly<NonNullable<Model["view"]>>;
	const q = view.question;
	const id = myId();
	switch (view.phase) {
		case "lobby":
			return {
				key: `lobby:${view.lobby.total}:${view.mode}:${model.me?.seated}:${view.pack?.name}`,
				build: () => [
					h(
						"section",
						{ class: "hero" },
						h("h1", { text: "Скоро начнём" }),
						h("p", {
							text: `${modeNames[view.mode]} · пак «${view.pack?.name ?? ""}»`,
						}),
						session.role === "player"
							? h("p", {
									class: "you",
									text:
										view.mode === "hall"
											? "Отвечать сможет каждый — держите клавиатуру наготове."
											: model.me?.seated
												? "Вы за столом. Разомните палец для кнопки."
												: "Вы в зале. Ведущий может пригласить вас за стол.",
								})
							: h("p", {
									class: "you",
									text: "Вы зритель: смотрите и болейте.",
								}),
						h(
							"p",
							{ class: "quiet" },
							`В лобби ${view.lobby.total}: `,
							view.lobby.names.join(", ") || "пока никого. Позовите друзей!",
							view.lobby.total > view.lobby.names.length
								? ` и ещё ${view.lobby.total - view.lobby.names.length}`
								: "",
						),
					),
				],
			};
		case "end":
			return {
				key: `end:${(view.winners ?? []).join()}`,
				build: () => [
					h(
						"section",
						{ class: "hero" },
						h("h1", {
							text: view.winners?.includes(id ?? "")
								? "Вы победили!"
								: "Игра окончена",
						}),
						h("p", { text: phaseLine(view, id) }),
					),
				],
			};
		case "intro":
		case "board":
		case "special":
		case "bidding":
		case "giving":
		case "pricing":
		case "removing":
			if (view.round && !(view.phase === "special" && q))
				return {
					key: `board:${view.phase}:${JSON.stringify(view.round)}:${view.chooser === id}:${view.question?.remover === id}`,
					build: () => {
						const round = view.round as NonNullable<typeof view.round>;
						return [
							h("h2", { class: "round-name", text: round.name }),
							board(round, {
								pick:
									view.phase === "board" && view.chooser === id
										? (theme, question) =>
												void act(session, "pick", { theme, question })
										: undefined,
								remove:
									view.phase === "removing" && view.question?.remover === id
										? (theme) => void act(session, "remove", { theme })
										: undefined,
							}),
						];
					},
				};
			break;
	}
	if (q) {
		const shown = Boolean(q.content);
		return {
			key: `q:${q.key}:${shown}:${view.phase === "reveal"}:${JSON.stringify(q.content?.map((c) => (c.kind === "text" ? "" : c.available)))}`,
			build: () => {
				const card = h(
					"article",
					{ class: `question ${q.type}` },
					questionHead(q),
				);
				if (view.phase === "special")
					card.append(
						h("p", {
							class: "special",
							text: typeNames[q.type] || "Особый вопрос",
						}),
					);
				else if (q.content) card.append(content(q.content, session));
				else
					card.append(
						h("p", {
							class: "text quiet",
							text: "Вопрос появится через мгновение…",
						}),
					);
				const reveal = revealBox(q, session);
				if (reveal) card.append(reveal);
				questionNode = card;
				return [card];
			},
		};
	}
	return { key: "empty", build: () => [h("p", { class: "quiet", text: "…" })] };
}

function paint() {
	const view = model.view;
	if (!view) return;
	const id = myId();
	packName.textContent = view.pack?.name ?? "";
	const mine = model.me;
	me.replaceChildren(
		...(mine
			? [
					avatar({ name: mine.name }),
					h("b", { text: points(mine.score) }),
					mine.rank ? h("small", { text: `${mine.rank} место` }) : null,
				].filter((x): x is HTMLElement => Boolean(x))
			: []),
	);
	const next = stageFor();
	if (next.key !== stageKey) {
		stageKey = next.key;
		questionNode = undefined;
		stage.replaceChildren(...next.build());
	}
	// The status line, the timer and the results change without rebuilding the question.
	let live = stage.querySelector<HTMLElement>(".live");
	if (!live) {
		live = h("div", { class: "live" });
		stage.append(live);
	}
	const q = view.question;
	const progress = model.progress;
	live.replaceChildren(
		...[
			h("p", { class: "phase", text: phaseLine(view, id) }),
			timerBar(view),
			view.phase === "writing" && progress
				? h("p", {
						class: "quiet",
						text: `Ответили: ${progress.submitted} из ${q?.participants ?? 0}`,
					})
				: null,
			view.phase === "staking" && progress
				? h("p", {
						class: "quiet",
						text: `Ставки сделали: ${progress.staked} из ${q?.participants ?? 0}`,
					})
				: null,
			q && questionNode ? resultsList(q) : null,
		].filter(present),
	);
	const key = JSON.stringify([
		view.phase,
		view.paused,
		q?.key,
		q?.answerer,
		q?.alone,
		q?.attempted,
		q?.bid,
		q?.giver,
		q?.receiver,
		mine,
	]);
	if (key !== dockKey) {
		dockKey = key;
		rebuild(dock, controls);
	}
	scores.replaceChildren(scoreboard(view, id));
	if (view.mode === "hall" && mine?.rank && mine.rank > 10)
		scores.append(
			h("p", {
				class: "quiet",
				text: `Вы на ${mine.rank} месте с ${points(mine.score)}.`,
			}),
		);
	if (view.table.length && view.audience > 0 && view.mode !== "hall")
		scores.append(
			h("p", { class: "quiet", text: `В зале ещё ${view.audience}` }),
		);
}

session.onFrame((frame) => {
	merge(model, frame);
	paint();
});

document.addEventListener("keydown", (event) => {
	if (event.code !== "Space" || event.repeat) return;
	const target = event.target as HTMLElement | null;
	if (
		target &&
		(target.tagName === "INPUT" ||
			target.tagName === "TEXTAREA" ||
			target.tagName === "BUTTON")
	)
		return;
	if (!dock.querySelector(".buzzer")) return;
	event.preventDefault();
	press();
});
