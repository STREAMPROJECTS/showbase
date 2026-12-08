import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { assets } from "../dist/apps/web/assets.js";
import { publicHtml } from "../dist/apps/web/serve.js";
export async function writeSite(out, relay) {
	// The same explicit public-file allowlist serves installed Host and HTTPS storefront.
	// Game reducers, ticket generators and Host storage are outside this list.
	for (const [url, [source]] of assets) {
		const file = join(out, url === "/" ? "index.html" : url.slice(1));
		await mkdir(dirname(file), { recursive: true });
		const body = await readFile(source);
		await writeFile(
			file,
			url === "/"
				? publicHtml(body.toString(), relay).replace(
						"<title>",
						`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src ${relay} ${relay.replace(/^ws/, "http")}; base-uri 'none'; form-action 'none'"><title>`,
					)
				: body,
		);
	}
}
