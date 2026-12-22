// What a link to Showbase looks like in Telegram, VK, Discord and other messengers: they read these tags and never run
// the page's scripts. The pictures are drawn by scripts/share-pictures.mjs.
import { desktopDeployment } from "../dist/apps/desktop/deployment.js";

const { site } = desktopDeployment([]);
const join = "Откройте ссылку в браузере и играйте с телефона или компьютера. Ставить ничего не нужно.";
export const shares = {
	"/": {
		image: "showbase",
		title: "Showbase — шоу-игры для стримов и вечеринок",
		text: "Ведущий открывает лобби, игроки входят по ссылке с телефона. Лотомаль, «Своя игра», «Поле чудес» и покер бесплатно.",
	},
	"/lotomal/": { image: "lotomal", title: "Вас зовут в Лотомаль", text: join },
	"/quiz/": { image: "quiz", title: "Вас зовут в «Свою игру»", text: join },
	"/wheel/": { image: "wheel", title: "Вас зовут на «Поле чудес»", text: join },
	"/poker/": { image: "poker", title: "Вас зовут за покерный стол", text: join },
};
const attribute = (value) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
export function shareTags(url) {
	const { image, title, text } = shares[url];
	const picture = `${site}/share/${image}.png`;
	// Only the site itself belongs in a search: a game page is empty without its lobby.
	return (url === "/" ? `<link rel="canonical" href="${site}/">` : '<meta name="robots" content="noindex">') +
		Object.entries({ "og:type": "website", "og:site_name": "Showbase", "og:locale": "ru_RU", "og:title": title, "og:description": text,
			"og:image": picture, "og:image:width": "1200", "og:image:height": "630", "og:image:alt": title })
			.map(([name, value]) => `<meta property="${name}" content="${attribute(value)}">`).join("") +
		`<meta name="description" content="${attribute(text)}"><meta name="twitter:card" content="summary_large_image">`;
}
// Files that search engines and browsers ask for by fixed addresses.
export const wellKnown = {
	"robots.txt": `User-agent: *\nAllow: /\nDisallow: /api/\nSitemap: ${site}/sitemap.xml\n`,
	"sitemap.xml": `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${site}/</loc></url></urlset>\n`,
};
