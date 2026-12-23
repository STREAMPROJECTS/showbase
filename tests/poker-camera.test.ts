// The camera button of the poker page: what goes on and off without anybody pressing it. The pictures themselves are
// checked with real browsers in tests/poker.e2e.mjs.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CameraLine } from "../games/poker/public/camera.js";

const track = (kind: string) => ({ kind, readyState: "live", stop() { this.readyState = "ended"; }, getSettings: () => ({}) });
let open: (tracks: ReturnType<typeof track>) => void;
const said: string[] = [], sent: [string, unknown][] = [];
const line = () => new CameraLine({ send: (op, data) => sent.push([op, data]), changed() {}, say: (text) => said.push(text) });
beforeEach(() => {
	vi.useFakeTimers();
	said.length = sent.length = 0;
	vi.stubGlobal("addEventListener", () => {});
	vi.stubGlobal("localStorage", { getItem: () => null, setItem() {} });
	vi.stubGlobal("navigator", {
		mediaDevices: {
			getUserMedia: () => new Promise((resolve) => (open = (one) => resolve({ getTracks: () => [one] }))),
			enumerateDevices: async () => [{ kind: "videoinput", deviceId: "", label: "" }],
		},
	});
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});
async function filmed(camera: CameraLine) {
	const one = track("video"), pressed = camera.turn("video", true);
	open(one);
	expect(await pressed).toBe(true);
	return one;
}

it("goes out after two minutes without the lobby, however often the page has tried to come back", async () => {
	const camera = line(), one = await filmed(camera);
	for (let s = 0; s < 110; s += 10) {
		camera.offline();
		vi.advanceTimersByTime(10_000);
	}
	expect(one.readyState).toBe("live");
	camera.offline();
	vi.advanceTimersByTime(10_000);
	expect(one.readyState).toBe("ended");
	expect(camera.mine.video).toBeNull();
	expect(said).toEqual(["Лобби не отвечает. Камера и микрофон выключены."]);
});
it("stays on when the lobby is back in time, and the next break has its own two minutes", async () => {
	const camera = line(), one = await filmed(camera);
	camera.offline();
	vi.advanceTimersByTime(100_000);
	camera.online();
	camera.offline();
	vi.advanceTimersByTime(100_000);
	expect(one.readyState).toBe("live");
	vi.advanceTimersByTime(20_000);
	expect(one.readyState).toBe("ended");
});
it("does not switch on for a person who has left the table while the browser was asking", async () => {
	const camera = line(), one = track("video"), pressed = camera.turn("video", true);
	camera.leave();
	open(one);
	expect(await pressed).toBe(false);
	expect(one.readyState).toBe("ended");
	expect(camera.mine.video).toBeNull();
});
it("tells the others that somebody is filmed only when the picture can reach them", async () => {
	await filmed(line());
	expect(sent.at(-1)).toEqual(["cam", { video: false, audio: false }]);
});
it("asks for the first permission instead of saying that there is no camera", async () => {
	expect(await line().devices("video")).toEqual({ list: [], unnamed: true });
	expect(await line().devices("audio")).toEqual({ list: [], unnamed: false });
});
