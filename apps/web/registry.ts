import { renderCounter } from "../../games/test-game/ui.js";

import { renderLotomal } from "../../games/lotomal/ui.js";

// Install-time allowlist. Only trusted UI entrypoints are bundled for this slice.
export const views = new Map<string, typeof renderLotomal>([
	["showbase.test-game@0.1.0", renderCounter],
	["lotomal@0.1.0", renderLotomal],
	["lotomal@0.1.1", renderLotomal],
	["lotomal@0.1.2", renderLotomal],
]);
