import { cp, mkdtemp, rename, rm, readFile, writeFile } from "node:fs/promises";
import { relayOrigin } from "../dist/apps/config.js";
import { writePortal } from "./alpha-site.mjs";
import { writeSite } from "./site-files.mjs";
const catalogPreview = process.env.SHOWBASE_CATALOG_PREVIEW === "1";
if (process.env.VERCEL && !catalogPreview && !relayOrigin.startsWith("wss://"))
	throw Error("Set SHOWBASE_RELAY_ORIGIN to the approved WSS endpoint");
const out = await mkdtemp("dist/web-build-");
await writeSite(out, relayOrigin);
await writePortal(out);
if (catalogPreview) {
	const index = `${out}/index.html`;
	const page = await readFile(index, "utf8");
	await writeFile(index, page.replace("<head>", '<head><meta name="showbase-catalog-preview" content="1">'));
	await writeFile(`${out}/play.html`, `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Комнаты · Showbase Preview</title><main><h1>Комнаты на этом стенде отключены</h1><p>Открыта тестовая витрина Showbase. Для игры используйте приглашение организатора на действующий сайт.</p><a href="/">В каталог</a></main></html>`);
}
if (process.env.VERCEL_ENV !== "production" && (process.env.SHOWBASE_COMPACT_PREVIEW === "1" ||
  (process.env.VERCEL_ENV === "preview" && process.env.VERCEL_GIT_COMMIT_REF === "codex/compact-gaming-ui"))) {
  await cp("design/compact", `${out}/compact`, { recursive: true });
}
await rm("dist/site", { recursive: true, force: true });
await rename(out, "dist/site");
