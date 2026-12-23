// The windows over the table: a person with their picture and volume, the camera and the microphone of this page, the
// order of the combinations.
import type { CameraLine } from "./camera.js";
import { icon } from "./icons.js";
import { cardView } from "./scene.js";
import type { Card } from "./table.js";
import { h, rebuild } from "./ui.js";

type Child = Node | null;
let open: { close(): void; draw(): void } | undefined;
export const closeSheet = () => open?.close();
export const drawSheet = () => open?.draw();

/** `still` stays as it is while the window is open; `draw` is asked again whenever the table changes. */
export function sheet(o: { title: string; still?: Child[]; draw?: () => Child[] | null; closed?: () => void; wide?: boolean }) {
	closeSheet();
	const before = document.activeElement;
	const live = h("div", { class: "live" });
	const close = () => {
		layer.remove();
		document.removeEventListener("keydown", key, true);
		open = undefined;
		o.closed?.();
		if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
	};
	const key = (event: KeyboardEvent) => {
		if (event.key !== "Escape" || document.querySelectorAll(".gate").length > 1) return;
		event.preventDefault();
		close();
	};
	const shut = h("button", { type: "button", class: "icon-button ghost", "aria-label": "Закрыть", onclick: close });
	shut.append(icon("cross"));
	const layer = h("div", { class: "gate dialog" },
		h("section", { class: `sheet${o.wide ? " wide" : ""}`, role: "dialog", "aria-modal": "true", "aria-label": o.title }, h("header", null, h("h2", { text: o.title }), shut), ...(o.still ?? []), live));
	layer.addEventListener("click", (event) => event.target === layer && close());
	document.addEventListener("keydown", key, true);
	const draw = () => {
		const next = o.draw?.();
		// The person of this window has left.
		if (next === null) close();
		else if (next) rebuild(live, () => next);
	};
	open = { close, draw };
	draw();
	document.body.append(layer);
	shut.focus({ preventScroll: true });
}

export function slider(label: string, value: number, change: (value: number) => void) {
	const number = h("output", { text: `${Math.round(value * 100)}%` });
	const input = h("input", { type: "range", min: 0, max: 100, step: 1, value: Math.round(value * 100), "aria-label": label });
	input.addEventListener("input", () => {
		number.textContent = `${input.value}%`;
		change(Number(input.value) / 100);
	});
	return h("label", { class: "slider" }, h("span", { text: label }), input, number);
}

/** The big picture of somebody at the table. */
export function person(o: { name: string; slot: number; own: boolean; camera: CameraLine; buttons(): Child[] | null }) {
	const video = h("video", { autoplay: true, playsinline: true, class: o.own ? "mirror" : "" });
	video.muted = true;
	const empty = h("p", { class: "quiet", text: "Камера выключена" });
	sheet({
		title: o.name, wide: true,
		still: [h("div", { class: "big-picture" }, video, empty), o.own ? null : slider("Громкость", o.camera.volume(o.slot), (v) => o.camera.volume(o.slot, v))],
		draw: () => {
			const { mine } = o.camera;
			const stream = o.own ? (mine.video ? (video.srcObject instanceof MediaStream && video.srcObject.getTracks()[0] === mine.video ? video.srcObject : new MediaStream([mine.video])) : null) : o.camera.picture(o.slot);
			if (video.srcObject !== stream) {
				video.srcObject = stream;
				if (stream) void video.play().catch(() => {});
			}
			video.hidden = !stream;
			empty.hidden = Boolean(stream);
			return o.buttons();
		},
		closed: () => {
			video.srcObject = null;
		},
	});
}

export async function deviceSheet(camera: CameraLine) {
	const part = async (kind: "video" | "audio", label: string) => {
		const { list, unnamed } = await camera.devices(kind);
		const none = unnamed ? (kind === "video" ? "Сначала включите камеру" : "Сначала включите микрофон") : kind === "video" ? "Камера не найдена" : "Микрофон не найден";
		const select = h("select", { "aria-label": label, disabled: !list.length },
			...(list.length ? list.map((d) => h("option", { value: d.id, text: d.name, selected: d.chosen })) : [h("option", { text: none })]));
		// Choosing a device means wanting it: it goes on with it.
		select.addEventListener("change", () => void camera.turn(kind, true, select.value));
		return h("label", { class: "field" }, h("span", { text: label }), select);
	};
	const parts = await Promise.all([part("video", "Камера"), part("audio", "Микрофон")]);
	sheet({
		title: "Камера и микрофон",
		still: [...parts, h("p", { class: "quiet small", text: "Выбранное устройство включается сразу. Картинку и звук видят игроки за столом, ведущий и его трансляция. Записи нет." })],
	});
}

const combos: readonly (readonly [name: string, cards: string, note: string])[] = [
	["Роял-флеш", "As Ks Qs Js Ts", "От десятки до туза одной масти"],
	["Стрит-флеш", "9h 8h 7h 6h 5h", "Пять подряд одной масти"],
	["Каре", "Qs Qh Qd Qc 4s", "Четыре одного достоинства"],
	["Фулл-хаус", "Ts Th Td 6c 6s", "Тройка и пара"],
	["Флеш", "Kd Jd 8d 5d 2d", "Пять одной масти"],
	["Стрит", "9c 8d 7s 6h 5c", "Пять подряд любых мастей"],
	["Тройка", "7s 7h 7d Kc 3s", "Три одного достоинства"],
	["Две пары", "Js Jd 4h 4c As", "Две разные пары"],
	["Пара", "As Ad 9c 6h 3d", "Две одного достоинства"],
	["Старшая карта", "Ac Jh 8s 5d 2c", "Решает самая высокая карта"],
];
export function help() {
	sheet({
		title: "Комбинации", wide: true,
		still: [
			h("ol", { class: "combos" }, ...combos.map(([name, cards, note]) =>
				h("li", null, h("span", { class: "row-cards" }, ...cards.split(" ").map((c) => cardView(c as Card))), h("b", { text: name }), h("small", { text: note })))),
			h("p", { class: "quiet small", text: "Комбинацию составляют пять лучших карт из семи: двух своих и пяти общих. Если они равны, банк делится." }),
		],
	});
}
