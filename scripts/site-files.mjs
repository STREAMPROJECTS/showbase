import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { assets } from "../dist/apps/web/assets.js";
import { policy, publicAsset } from "../dist/apps/web/serve.js";
export async function writeSite(out, relay) {
	// The same explicit public-file allowlist serves installed Host and HTTPS storefront.
	// Game reducers, ticket generators and Host storage are outside this list.
	for (const [url, [source, mime]] of assets) {
		const file = join(out, url === "/" || url.endsWith("/") ? url.slice(1) + "index.html" : url.slice(1));
		await mkdir(dirname(file), { recursive: true });
		const body = await readFile(source);
		await writeFile(
			file,
			url === "/"
				? publicAsset(url, body, relay).replace(
						"<title>",
						`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src ${relay} ${relay.replace(/^ws/, "http")}; base-uri 'none'; form-action 'none'"><title>`,
					)
				: ["/lotomal/", "/quiz/", "/wheel/"].some((folder) => url.startsWith(folder)) && mime.startsWith("text/html")
					? // Static hosting sends no page policy of its own; the original pages carry it inline.
						publicAsset(url, body, relay).toString("utf8").replace(
							"<head>",
							`<head><meta http-equiv="Content-Security-Policy" content="${policy(url, relay).replace("frame-ancestors 'none'; ", "")}">`,
						)
					: publicAsset(url, body, relay),
		);
	}
}
