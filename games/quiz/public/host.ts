// The showman's screen: pack, mode, players, judging and the flow of the game.
import type {
	OwnerView,
	PublicView,
	QuestionView,
	Settings,
} from "../model.js";
import { openSession } from "./session.js";
import {
	act,
	askDialog,
	avatar,
	count,
	board,
	byId,
	confirmDialog,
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
	rulesBox,
	signed,
	statusBanner,
	timerBar,
	timers,
	toast,
	typeNames,
} from "./ui.js";

const session = openSession();
const model: Model = {};
document.body.dataset.role = "owner";
statusBanner(session);
timers(session);
byId("rules").replaceWith(rulesBox());
const setup = byId("setup");
const center = byId("center");
const side = byId("side");
const top = byId("top-actions");
const roomBox = byId("room");
const packName = byId("pack");

let setupKey = "";
let questionKey = "";
let uploading: { name: string; share: number } | undefined;

const inGame = (view: PublicView) =>
	view.phase !== "lobby" && view.phase !== "end";
const questionPhases = [
	"special",
	"bidding",
	"giving",
	"pricing",
	"staking",
	"reading",
	"buzz",
	"answering",
	"judging",
	"writing",
	"review",
];
const name = (id: string | undefined) => {
	if (!id) return "";
	return (
		model.owner?.players.find((p) => p.id === id)?.name ??
		model.view?.table.find((p) => p.id === id)?.name ??
		"Игрок"
	);
};
const megabytes = (n: number) =>
	!n
		? "встроенный"
		: n < 1024 * 1024
			? "меньше 1 МБ"
			: `${(n / 1024 / 1024).toLocaleString("ru-RU", { maximumFractionDigits: 1 })} МБ`;

// ---------- packs ----------

async function upload(file: File) {
	if (!/\.siq$/i.test(file.name))
		return toast("Нужен файл пака с расширением .siq.", "error");
	if (file.size > 500 * 1024 * 1024)
		return toast("Пак больше 500 МБ — такой не поместится.", "error");
	const ack = await act(session, "upload-token");
	if (!ack.ok || !ack.token) return;
	uploading = { name: file.name, share: 0 };
	setupKey = "";
	paint();
	const xhr = new XMLHttpRequest();
	xhr.open("POST", "/app/upload");
	xhr.setRequestHeader("X-Showbase-Upload", ack.token);
	xhr.setRequestHeader("Content-Type", "application/octet-stream");
	xhr.upload.onprogress = (event) => {
		if (!uploading || !event.lengthComputable) return;
		uploading.share = event.loaded / event.total;
		const bar = setup.querySelector<HTMLElement>(".upload-progress");
		bar?.style.setProperty("--left", uploading.share.toFixed(3));
		const label = setup.querySelector<HTMLElement>(".upload-label");
		if (label)
			label.textContent =
				uploading.share >= 1
					? "Распаковываем вопросы и картинки…"
					: `Загружаем ${Math.round(uploading.share * 100)}%`;
	};
	const finish = (message: string, ok: boolean) => {
		uploading = undefined;
		setupKey = "";
		toast(message, ok ? "info" : "error");
		paint();
	};
	xhr.onload = () => {
		let body: {
			ok?: boolean;
			message?: string;
			pack?: { name: string; questions: number };
		} = {};
		try {
			body = JSON.parse(xhr.responseText) as typeof body;
		} catch {}
		if (xhr.status === 200 && body.ok && body.pack)
			finish(
				`Пак «${body.pack.name}» готов: ${count(body.pack.questions, "вопрос", "вопроса", "вопросов")}.`,
				true,
			);
		else finish(body.message ?? "Не удалось загрузить пак.", false);
	};
	xhr.onerror = () =>
		finish("Связь с Showbase прервалась во время загрузки.", false);
	xhr.send(file);
}

function packsPanel(owner: OwnerView, lobby: boolean) {
	const picker = h("input", { type: "file", accept: ".siq", hidden: true });
	picker.addEventListener("change", () => {
		const file = picker.files?.[0];
		picker.value = "";
		if (file) void upload(file);
	});
	const list = h("div", { class: "packs" });
	for (const pack of owner.packs) {
		const chosen = pack.id === owner.packId;
		list.append(
			h(
				"article",
				{ class: chosen ? "pack chosen" : "pack" },
				h("b", { text: pack.name }),
				h("small", {
					text: [
						pack.authors.length ? pack.authors.join(", ") : "",
						`${count(pack.rounds, "раунд", "раунда", "раундов")} · ${count(pack.questions, "вопрос", "вопроса", "вопросов")}`,
						megabytes(pack.bytes),
					]
						.filter(Boolean)
						.join(" · "),
				}),
				h(
					"div",
					{ class: "row-buttons" },
					chosen
						? h("span", { class: "chip", text: "Выбран" })
						: h("button", {
								type: "button",
								disabled: !lobby,
								text: "Играть этим паком",
								onclick: () => void act(session, "pack", { pack: pack.id }),
							}),
					pack.id !== "demo" && !chosen
						? h("button", {
								type: "button",
								class: "ghost",
								text: "Удалить",
								onclick: async () => {
									if (
										await confirmDialog({
											title: "Удалить пак?",
											text: `«${pack.name}» и его картинки пропадут с этого компьютера.`,
											action: "Удалить",
											danger: true,
										})
									)
										await act(session, "delete-pack", { pack: pack.id });
								},
							})
						: null,
				),
			),
		);
	}
	return h(
		"section",
		{ class: "card" },
		h("h2", { text: "Пак вопросов" }),
		h("p", {
			class: "quiet",
			text: "Подходят паки SIGame в формате .siq. Загруженные паки остаются на этом компьютере — в следующем лобби их не придётся искать.",
		}),
		list,
		session.local
			? uploading
				? h(
						"div",
						{ class: "upload" },
						h("span", {
							class: "upload-label",
							text: `Загружаем ${Math.round(uploading.share * 100)}%`,
						}),
						h("div", { class: "timer upload-progress" }, h("i")),
					)
				: h(
						"button",
						{
							type: "button",
							class: "primary",
							disabled: !lobby,
							text: "Загрузить пак .siq",
							onclick: () => picker.click(),
						},
						picker,
					)
			: h("p", {
					class: "quiet",
					text: "Паки загружаются с компьютера ведущего: откройте экран ведущего в Showbase.",
				}),
	);
}

function switchRow(
	label: string,
	key: keyof Settings,
	value: boolean,
	hint?: string,
) {
	return h(
		"label",
		{ class: "switch" },
		h("input", {
			type: "checkbox",
			checked: value,
			onchange: (event: Event) =>
				void act(session, "settings", {
					settings: { [key]: (event.target as HTMLInputElement).checked },
				}),
		}),
		h(
			"span",
			null,
			h("b", { text: label }),
			hint ? h("small", { text: hint }) : null,
		),
	);
}
function secondsRow(
	label: string,
	key: "answerSeconds" | "hallSeconds",
	value: number,
	options: number[],
) {
	const select = h("select", {
		onchange: (event: Event) =>
			void act(session, "settings", {
				settings: { [key]: Number((event.target as HTMLSelectElement).value) },
			}),
	});
	for (const n of options)
		select.append(
			h("option", { value: n, selected: n === value, text: `${n} секунд` }),
		);
	return h("label", { class: "field" }, h("span", { text: label }), select);
}

function setupPanel(view: PublicView, owner: OwnerView) {
	const lobby = view.phase === "lobby";
	const s = view.settings;
	const modes = (["classic", "hall", "blitz"] as const).map((mode) =>
		h(
			"button",
			{
				type: "button",
				role: "radio",
				class: "mode",
				"aria-checked": String(s.mode === mode),
				disabled: !lobby,
				onclick: () => void act(session, "settings", { settings: { mode } }),
			},
			h("b", { text: modeNames[mode] }),
			h("small", {
				text:
					mode === "classic"
						? "До 8 игроков за столом, кнопка, вы судите."
						: mode === "hall"
							? "Отвечают все зрители, проверка сама, вы спорные засчитываете."
							: "Вопросы подряд, 10 секунд, проверка автоматическая.",
			}),
		),
	);
	return [
		packsPanel(owner, lobby),
		h(
			"section",
			{ class: "card" },
			h("h2", { text: "Режим" }),
			h(
				"div",
				{ class: "modes", role: "radiogroup", "aria-label": "Режим игры" },
				...modes,
			),
			s.mode === "hall"
				? switchRow(
						"Штраф за ошибку",
						"hallPenalty",
						s.hallPenalty,
						"Неверный ответ отнимает цену вопроса.",
					)
				: switchRow(
						"Штраф за ошибку",
						"penalty",
						s.penalty,
						"Неверный ответ отнимает цену вопроса.",
					),
			s.mode !== "hall"
				? switchRow(
						"Фальстарт",
						"falseStart",
						s.falseStart,
						"Нажал до конца чтения — кнопка засыпает на секунду.",
					)
				: null,
			switchRow(
				"Картинки и звук на телефонах",
				"phones",
				s.phones,
				"Выключите, если игроков много: медиа останутся на трансляции.",
			),
			s.mode === "classic"
				? secondsRow(
						"Время на ответ",
						"answerSeconds",
						s.answerSeconds,
						[10, 15, 20, 30, 45, 60],
					)
				: null,
			s.mode === "hall"
				? secondsRow(
						"Время на ответ",
						"hallSeconds",
						s.hallSeconds,
						[15, 20, 25, 30, 45, 60],
					)
				: null,
		),
		h(
			"section",
			{ class: "card start" },
			view.phase === "end"
				? h(
						"div",
						{ class: "row-buttons" },
						h("button", {
							type: "button",
							class: "primary",
							text: "Сыграть ещё раз",
							onclick: () => void act(session, "start"),
						}),
						h("button", {
							type: "button",
							text: "Вернуться в лобби",
							onclick: () => void act(session, "reset"),
						}),
					)
				: h("button", {
						type: "button",
						class: "primary big",
						text: "Начать игру",
						onclick: () => void act(session, "start"),
					}),
			view.mode !== "hall"
				? h("p", {
						class: "quiet",
						text: `За столом ${view.table.length} из 8. Остальные — зрители в зале.`,
					})
				: h("p", {
						class: "quiet",
						text: `Игроков в лобби: ${view.lobby.total}.`,
					}),
		),
	];
}

// ---------- the game ----------

function controlBar(view: PublicView, owner: OwnerView) {
	const q = view.question;
	const buttons: (HTMLElement | null)[] = [];
	const add = (text: string, op: string, primary = false) =>
		buttons.push(
			h("button", {
				type: "button",
				class: primary ? "primary" : "",
				text,
				onclick: () => void act(session, op),
			}),
		);
	if (
		view.phase === "intro" ||
		view.phase === "special" ||
		view.phase === "reveal"
	)
		add("Дальше", "next", true);
	if (view.phase === "reading")
		add(q?.alone ? "Хватит читать" : "Открыть кнопку", "open", true);
	if (view.phase === "writing") add("Закончить приём ответов", "close");
	if (view.phase === "staking") add("Закрыть ставки", "close");
	if (view.phase === "review" && view.mode === "hall")
		add("Подвести итог", "close", true);
	if (view.phase === "review" && view.mode !== "hall")
		add("Засчитать по подсказкам", "auto");
	if (questionPhases.includes(view.phase))
		buttons.push(
			h("button", {
				type: "button",
				class: "ghost",
				text: "Пропустить вопрос",
				onclick: () => void act(session, "skip"),
			}),
		);
	const rounds = h("select", { "aria-label": "Перейти к раунду" });
	for (const [i, r] of owner.rounds.entries())
		rounds.append(
			h("option", { value: i, selected: i === view.round?.index, text: r }),
		);
	rounds.addEventListener("change", async () => {
		const index = Number(rounds.value);
		if (
			await confirmDialog({
				title: "Перейти к другому раунду?",
				text: `Текущий вопрос закончится, начнётся «${owner.rounds[index]}».`,
				action: "Перейти",
			})
		)
			await act(session, "round", { round: index });
		else paint(true);
	});
	return h(
		"div",
		{ class: "controls" },
		...buttons,
		h("label", { class: "field inline" }, h("span", { text: "Раунд" }), rounds),
	);
}

function judging(view: PublicView, owner: OwnerView, q: QuestionView) {
	const out: (HTMLElement | null)[] = [];
	if ((view.phase === "answering" || view.phase === "judging") && q.answerer) {
		out.push(
			h(
				"section",
				{ class: "judge" },
				h("span", { class: "label", text: `Отвечает ${name(q.answerer)}` }),
				h("strong", { class: "typed", text: owner.typed ?? "пишет ответ…" }),
				owner.typed !== undefined
					? h("span", {
							class: owner.hint ? "chip good" : "chip",
							text: owner.hint
								? "Похоже на правильный"
								: "Не совпадает с ответами пака",
						})
					: null,
				h(
					"div",
					{ class: "row-buttons" },
					h("button", {
						type: "button",
						class: "primary good",
						text: "Верно",
						onclick: () => void act(session, "judge", { right: true }),
					}),
					h("button", {
						type: "button",
						class: "danger",
						text: "Неверно",
						onclick: () => void act(session, "judge", { right: false }),
					}),
				),
			),
		);
	}
	if (view.phase === "bidding" && q.bid) {
		const bid = q.bid;
		out.push(
			h("p", {
				class: "info",
				text: bid.opened
					? `Ставка ${points(bid.stake)}${bid.allIn ? " (ва-банк)" : ""} — ${name(bid.leader)}. Пас: ${bid.passed.map(name).join(", ") || "пока никто"}.`
					: `Номинал ${points(bid.nominal)}. Первым ставит ${name(bid.turn)}.`,
			}),
		);
	}
	if (view.phase === "giving") {
		const receivers = view.table.filter(
			(p) =>
				q.selection !== "exceptCurrent" ||
				p.id !== q.giver ||
				view.table.length === 1,
		);
		out.push(
			h(
				"div",
				{ class: "row-buttons" },
				h("span", { class: "label", text: "Отдать за игрока:" }),
				...receivers.map((p) =>
					h("button", {
						type: "button",
						text: p.name,
						onclick: () => void act(session, "give", { to: p.id }),
					}),
				),
			),
		);
	}
	if (view.phase === "pricing" && q.priceSet)
		out.push(
			h("p", {
				class: "info",
				text: `Цены на выбор: ${priceChoices(q.priceSet).map(points).join(", ")}.`,
			}),
		);
	if (view.phase === "staking" || Object.keys(owner.stakes).length)
		out.push(
			h(
				"ul",
				{ class: "answers" },
				...Object.entries(owner.stakes).map(([id, stake]) =>
					h(
						"li",
						null,
						h("b", { text: name(id) }),
						h("span", { text: `ставка ${points(stake)}` }),
					),
				),
			),
		);
	if (
		(view.phase === "writing" || view.phase === "review") &&
		view.mode !== "hall"
	) {
		out.push(
			h(
				"ul",
				{ class: "answers" },
				...owner.answers.map((a) =>
					h(
						"li",
						{
							class:
								a.verdict === undefined ? "" : a.verdict ? "right" : "wrong",
						},
						h("b", { text: a.name }),
						a.stake !== undefined
							? h("small", { text: `ставка ${points(a.stake)}` })
							: null,
						h("span", {
							class: "said",
							text: a.text
								? `«${a.text}»`
								: view.phase === "writing"
									? "пишет…"
									: "без ответа",
						}),
						a.text
							? h("span", {
									class: a.hint ? "chip good" : "chip",
									text: a.hint ? "похоже" : "не совпадает",
								})
							: null,
						view.phase === "review" && a.verdict === undefined
							? h(
									"span",
									{ class: "row-buttons" },
									h("button", {
										type: "button",
										class: "good",
										text: "Верно",
										onclick: () =>
											void act(session, "verdict", {
												player: a.player,
												right: true,
											}),
									}),
									h("button", {
										type: "button",
										class: "danger",
										text: "Неверно",
										onclick: () =>
											void act(session, "verdict", {
												player: a.player,
												right: false,
											}),
									}),
								)
							: null,
					),
				),
			),
		);
	}
	if (
		(view.phase === "writing" || view.phase === "review") &&
		view.mode === "hall"
	) {
		out.push(
			h("p", {
				class: "info",
				text: `Разных ответов: ${owner.groups.length}${owner.silent ? ` · молчат: ${owner.silent}` : ""}`,
			}),
			h(
				"ul",
				{ class: "answers groups" },
				...owner.groups.map((g) => {
					const verdict = g.verdict ?? g.hint;
					return h(
						"li",
						{ class: verdict ? "right" : "wrong" },
						h("span", { class: "said", text: `«${g.text}»` }),
						h("small", { text: `× ${g.count}` }),
						g.verdict === undefined
							? h("span", {
									class: "chip",
									text: g.hint ? "засчитается" : "не засчитается",
								})
							: null,
						view.phase === "review"
							? h("button", {
									type: "button",
									class: verdict ? "danger" : "good",
									text: verdict ? "Не засчитывать" : "Засчитать",
									onclick: () =>
										void act(session, "group", { key: g.key, right: !verdict }),
								})
							: null,
					);
				}),
			),
		);
	}
	if (view.phase === "reveal" && q.results.length) {
		out.push(
			h(
				"ul",
				{ class: "answers" },
				...q.results.map((r) =>
					h(
						"li",
						{ class: r.right ? "right" : "wrong" },
						h("b", { text: r.name }),
						r.text ? h("span", { class: "said", text: `«${r.text}»` }) : null,
						h("span", { class: "delta", text: signed(r.delta) }),
						h("button", {
							type: "button",
							class: "ghost",
							text: r.right ? "Не засчитывать" : "Засчитать",
							onclick: () =>
								void act(session, "overrule", {
									player: r.player,
									right: !r.right,
								}),
						}),
					),
				),
			),
		);
	}
	return out;
}

function gamePanel(view: PublicView, owner: OwnerView) {
	const q = view.question;
	const parts: (HTMLElement | null)[] = [
		controlBar(view, owner),
		h("p", { class: "phase", text: phaseLine(view, undefined, owner) }),
		timerBar(view),
	];
	const onBoard =
		["intro", "board", "removing"].includes(view.phase) ||
		(view.phase === "special" && !q);
	if (view.round && (onBoard || !q))
		parts.push(
			board(view.round, {
				pick:
					view.phase === "board"
						? (theme, question) =>
								void act(session, "pick", { theme, question })
						: undefined,
				remove:
					view.phase === "removing"
						? (theme) => void act(session, "remove", { theme })
						: undefined,
				marks: owner.board,
			}),
		);
	if (q && !onBoard) {
		let card = center.querySelector<HTMLElement>(".question");
		const key = `${q.key}:${owner.content.length}`;
		if (!card || key !== questionKey) {
			questionKey = key;
			card = h(
				"article",
				{ class: `question owner ${q.type}` },
				questionHead(q),
				q.type !== "simple"
					? h("p", { class: "special small", text: typeNames[q.type] })
					: null,
				content(owner.content, session),
				h(
					"section",
					{ class: "key" },
					h("span", { class: "label", text: "Ответ" }),
					h("strong", { text: owner.right.join(" / ") || "в паке не указан" }),
					owner.wrong.length
						? h("small", { text: `Не принимать: ${owner.wrong.join(", ")}` })
						: null,
					owner.comment ? h("small", { text: owner.comment }) : null,
					owner.answer.length ? content(owner.answer, session) : null,
				),
			);
		}
		parts.push(card, ...judging(view, owner, q));
	}
	return parts;
}

function endPanel(view: PublicView, owner: OwnerView) {
	const ranked = [...owner.players]
		.filter((p) => view.mode === "hall" || p.seated)
		.sort((a, b) => b.score - a.score);
	return [
		h("h2", {
			text: view.winners?.length
				? `Победа: ${view.winners.map(name).join(", ")}`
				: "Игра окончена",
		}),
		h(
			"ol",
			{ class: "standings" },
			...ranked
				.slice(0, 20)
				.map((p) =>
					h(
						"li",
						null,
						avatar(p),
						h("b", { class: "name", text: p.name }),
						h("span", { class: "score", text: points(p.score) }),
					),
				),
		),
	];
}

function playersPanel(view: PublicView, owner: OwnerView) {
	const table = view.mode !== "hall";
	const busy = questionPhases.includes(view.phase);
	return [
		h("h2", { text: `Игроки · ${owner.playersTotal}` }),
		table
			? h("p", {
					class: "quiet",
					text: "За столом до 8 человек. Остальные смотрят из зала.",
				})
			: null,
		owner.players.length
			? h(
					"ul",
					{ class: "people" },
					...owner.players.map((p) =>
						h(
							"li",
							{
								class: [
									p.seated && table ? "seated" : "",
									p.online ? "" : "away",
								]
									.join(" ")
									.trim(),
							},
							avatar(p),
							h(
								"span",
								{ class: "who" },
								h("b", { text: p.name }),
								h("small", {
									text: p.online
										? p.seated && table
											? "за столом"
											: "в зале"
										: "не в сети",
								}),
							),
							h("button", {
								type: "button",
								class: "score",
								title: "Изменить счёт",
								text: points(p.score),
								onclick: async () => {
									const value = await askDialog({
										title: `Счёт: ${p.name}`,
										label: "Новый счёт",
										value: String(p.score),
										type: "number",
										action: "Сохранить",
									});
									if (value === null) return;
									const n = Math.round(Number(value));
									if (!Number.isFinite(n))
										return toast("Нужно число.", "error");
									await act(session, "score", { player: p.id, value: n });
								},
							}),
							table
								? h("button", {
										type: "button",
										class: "ghost",
										disabled: busy,
										text: p.seated ? "В зал" : "За стол",
										onclick: () =>
											void act(session, "seat", {
												player: p.id,
												on: !p.seated,
											}),
									})
								: null,
							table &&
								p.seated &&
								(view.phase === "board" ||
									view.phase === "intro" ||
									view.phase === "reveal") &&
								view.chooser !== p.id
								? h("button", {
										type: "button",
										class: "ghost",
										text: "Выбирает",
										onclick: () =>
											void act(session, "chooser", { player: p.id }),
									})
								: null,
						),
					),
				)
			: h("p", {
					class: "quiet",
					text: "Пока никого. Отправьте зрителям ссылку — и стол заполнится быстрее, чем остынет чай.",
				}),
	];
}

function paint(force = false) {
	const view = model.view;
	const owner = model.owner;
	if (!view || !owner) return;
	packName.textContent = view.pack?.name ?? "";
	roomBox.replaceChildren(
		...(model.join?.code
			? [
					h("span", { class: "label", text: "Код" }),
					h("b", { text: model.join.code }),
				]
			: []),
	);
	top.replaceChildren(
		...[
			inGame(view)
				? h("button", {
						type: "button",
						text: view.paused ? "Продолжить" : "Пауза",
						onclick: () => void act(session, view.paused ? "resume" : "pause"),
					})
				: null,
			inGame(view)
				? h("button", {
						type: "button",
						class: "ghost",
						text: "Завершить игру",
						onclick: async () => {
							if (
								await confirmDialog({
									title: "Завершить игру?",
									text: "Счёт зафиксируется, победители — по текущим очкам.",
									action: "Завершить",
								})
							)
								await act(session, "end");
						},
					})
				: null,
		].filter(present),
	);
	const lobby = !inGame(view);
	setup.hidden = !lobby;
	if (lobby) {
		const key = JSON.stringify([
			owner.packs,
			owner.packId,
			view.settings,
			view.phase,
			view.table.length,
			view.lobby.total,
			Boolean(uploading),
		]);
		if (key !== setupKey || force) {
			setupKey = key;
			setup.replaceChildren(...setupPanel(view, owner));
		}
		questionKey = "";
		center.replaceChildren(
			...(view.phase === "end"
				? endPanel(view, owner)
				: [
						h("h2", { text: "Лобби" }),
						h("p", {
							text: `${modeNames[view.mode]} · «${view.pack?.name ?? ""}»`,
						}),
						h("p", {
							class: "quiet",
							text: model.join
								? `Игроки заходят на ${model.join.site} с кодом ${model.join.code}.`
								: "",
						}),
					]),
		);
	} else {
		setupKey = "";
		const parts = gamePanel(view, owner).filter(present);
		// The question card keeps its media elements between updates.
		center.replaceChildren(...parts);
	}
	side.replaceChildren(...playersPanel(view, owner).filter(present));
}

session.onFrame((frame) => {
	merge(model, frame);
	paint();
});
