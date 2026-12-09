import { renderCounter } from "../../games/test-game/ui.js";

// Install-time allowlist. Only trusted UI entrypoints are bundled for this slice.
// Lotomal brings its own original pages under /lotomal/ and does not use this room page.
export type View = (
	root: HTMLElement,
	view: Record<string, unknown>,
	role: string,
	act: (kind: string, payload?: Record<string, unknown>) => void,
	enabled: boolean,
	requestPage?: (name: string, cursor: number) => void,
) => void;
export const views = new Map<string, View>([
	["showbase.test-game@0.1.0", renderCounter],
]);
