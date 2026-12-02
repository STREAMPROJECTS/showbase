import { renderCounter } from "../../games/test-game/ui.js";

// Install-time allowlist. Only trusted UI entrypoints are bundled for this slice.
export const views = new Map([["showbase.test-game@0.1.0", renderCounter]]);
