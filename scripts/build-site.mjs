import { mkdtemp, rename, rm } from "node:fs/promises";
import { relayOrigin } from "../dist/apps/config.js";
import { writePortal } from "./alpha-site.mjs";
import { writeSite } from "./site-files.mjs";
if (process.env.VERCEL && !relayOrigin.startsWith("wss://"))
	throw Error("Set SHOWBASE_RELAY_ORIGIN to the approved WSS endpoint");
const out = await mkdtemp("dist/web-build-");
await writeSite(out, relayOrigin);
await writePortal(out);
await rm("dist/site", { recursive: true, force: true });
await rename(out, "dist/site");
