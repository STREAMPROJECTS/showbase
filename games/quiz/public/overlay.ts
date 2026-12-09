// The OBS scene, 1920×1080: no controls, only what the stream should see.
import { openSession } from "./session.js";
import {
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
	questionHead,
	resultsList,
	revealBox,
	scoreboard,
	statusBanner,
	timerBar,
	timers,
	typeNames,
} from "./ui.js";

const session = openSession();
const model: Model = {};
const params = new URLSearchParams(location.search);
if (params.get("variant") === "clear")
	document.documentElement.classList.add("transparent");
document.body.dataset.role = "overlay";
statusBanner(session);
timers(session);
const canvas = byId("canvas");
const main = byId("main");
const head = byId("head");
const foot = byId("foot");

// The scene is drawn at 1920×1080 and scaled to whatever size OBS gives the browser source.
function scaleScene() {
	const scale = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
	canvas.style.setProperty("--scale", String(scale));
}
window.addEventListener("resize", scaleScene);
scaleScene();

let mainKey = "";

function lobby() {
	const view = model.view as NonNullable<Model["view"]>;
	const join = model.join;
	return [
		h(
			"section",
			{ class: "scene-lobby" },
			h("img", { src: "/quiz/mark.svg", alt: "", class: "mark" }),
			h("h1", { text: "Своя кнопка" }),
			h("p", {
				class: "sub",
				text: `${modeNames[view.mode]} · пак «${view.pack?.name ?? ""}»`,
			}),
			join?.code
				? h(
						"div",
						{ class: "join" },
						h("span", { text: `Заходите на ${join.site}` }),
						h("span", { text: "код лобби" }),
						h("strong", { text: join.code }),
					)
				: null,
			h("p", { class: "count", text: `Уже в игре: ${view.lobby.total}` }),
			h(
				"ul",
				{ class: "names" },
				...view.lobby.names.map((n) => h("li", { text: n })),
				view.lobby.total > view.lobby.names.length
					? h("li", {
							class: "more",
							text: `и ещё ${view.lobby.total - view.lobby.names.length}`,
						})
					: null,
			),
		),
	];
}

function paint() {
	const view = model.view;
	if (!view) return;
	head.replaceChildren(
		...[
			h("img", { src: "/quiz/mark.svg", alt: "" }),
			h("b", { class: "brand", text: "Своя кнопка" }),
			view.round ? h("span", { text: view.round.name }) : null,
			view.host
				? h("span", { class: "host" }, avatar(view.host), view.host.name)
				: null,
		].filter(present),
	);
	const q = view.question;
	let key: string;
	let build: () => (HTMLElement | null)[];
	if (view.phase === "lobby") {
		key = `lobby:${JSON.stringify(view.lobby)}:${JSON.stringify(model.join)}:${view.mode}:${view.pack?.name}`;
		build = lobby;
	} else if (view.phase === "end") {
		key = `end:${(view.winners ?? []).join()}`;
		build = () => {
			const winners = view.table.filter((p) => view.winners?.includes(p.id));
			return [
				h(
					"section",
					{ class: "scene-end" },
					h("h1", { text: winners.length ? "Победа!" : "Игра окончена" }),
					h(
						"div",
						{ class: "winners" },
						...winners.map((p) =>
							h(
								"div",
								{ class: "winner" },
								avatar(p, "xl"),
								h("b", { text: p.name }),
								h("span", { text: points(p.score) }),
							),
						),
					),
					!winners.length
						? h("p", { text: "Победила дружба. И немного случайность." })
						: null,
				),
			];
		};
	} else if (q && !["intro", "board", "removing"].includes(view.phase)) {
		key = `q:${q.key}:${Boolean(q.content)}:${view.phase === "reveal"}:${view.phase === "special"}`;
		build = () => [
			h(
				"article",
				{ class: `question stream ${q.type}` },
				questionHead(q),
				view.phase === "special"
					? h("p", {
							class: "special",
							text: typeNames[q.type] || "Особый вопрос",
						})
					: q.content
						? content(q.content, session, { autoplay: true })
						: h("p", { class: "text quiet", text: "Внимание, вопрос!" }),
				revealBox(q, session, { autoplay: true }),
			),
		];
	} else if (view.round) {
		key = `board:${JSON.stringify(view.round)}`;
		build = () => [board(view.round as NonNullable<typeof view.round>)];
	} else {
		key = "empty";
		build = () => [];
	}
	if (key !== mainKey) {
		mainKey = key;
		main.replaceChildren(...build().filter(present));
	}
	let live = main.querySelector<HTMLElement>(".live");
	if (!live) {
		live = h("div", { class: "live" });
		main.append(live);
	}
	live.replaceChildren(
		...[
			view.phase !== "lobby"
				? h("p", { class: "phase", text: phaseLine(view, undefined) })
				: null,
			view.phase !== "lobby" ? timerBar(view) : null,
			view.phase === "writing" && model.progress
				? h("p", {
						class: "quiet",
						text: `Ответили: ${model.progress.submitted}`,
					})
				: null,
			q && view.phase !== "special" ? resultsList(q) : null,
		].filter(present),
	);
	foot.replaceChildren(
		view.phase === "lobby" ? h("span") : scoreboard(view),
		model.join?.code && view.phase !== "lobby"
			? h("p", {
					class: "join-hint",
					text: `${model.join.site} · код ${model.join.code}`,
				})
			: h("span"),
	);
}

session.onFrame((frame) => {
	merge(model, frame);
	paint();
});
