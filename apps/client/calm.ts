// A button replaced under the finger is never clicked: the press is lost. News from the Host may come at any moment,
// so a page draws at once, but waits while something is being pressed. The room pages have the same in
// games/quiz/public/ui.ts; the two are built and shipped apart.
let pressed = false;
let timer: ReturnType<typeof setTimeout> | undefined;
const waiting = new Set<() => void>();
function release() {
	pressed = false;
	clearTimeout(timer);
	for (const draw of [...waiting]) {
		waiting.delete(draw);
		draw();
	}
}
addEventListener("pointerdown", (event) => {
	if (!(event.target instanceof Element && event.target.closest("button, a, label, select, summary"))) return;
	pressed = true;
	clearTimeout(timer);
	// The finger may go up outside the window; the page does not stand still because of it.
	timer = setTimeout(release, 1500);
}, true);
// A touch is followed by its click a moment later.
for (const name of ["pointerup", "pointercancel"]) addEventListener(name, () => setTimeout(release, 60), true);
addEventListener("click", () => {
	// What the click itself changes is drawn at once.
	pressed = false;
	setTimeout(release);
}, true);

export const calm = (draw: () => void) => () => {
	if (pressed) waiting.add(draw);
	else draw();
};
