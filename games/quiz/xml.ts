// A small XML reader for pack descriptions. It never fetches anything and never expands
// declared entities: a DOCTYPE is skipped, so no external entity or entity bomb can reach it.

export interface XmlElement {
	name: string;
	attrs: Record<string, string>;
	children: XmlNode[];
}
export type XmlNode = XmlElement | string;

const named: Record<string, string> = {
	lt: "<",
	gt: ">",
	amp: "&",
	quot: '"',
	apos: "'",
};

function decode(text: string) {
	if (!text.includes("&")) return text;
	return text.replace(
		/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z]{2,8});/g,
		(whole, body: string) => {
			if (body.startsWith("#x") || body.startsWith("#")) {
				const code = body.startsWith("#x")
					? Number.parseInt(body.slice(2), 16)
					: Number.parseInt(body.slice(1), 10);
				return code > 0 &&
					code <= 0x10ffff &&
					!(code >= 0xd800 && code <= 0xdfff)
					? String.fromCodePoint(code)
					: "";
			}
			return named[body] ?? whole;
		},
	);
}
// Namespace prefixes do not matter to packs: <siq:package> and <package> are the same element.
const local = (name: string) => name.slice(name.indexOf(":") + 1);

export class XmlError extends Error {}

export function parseXml(
	input: string,
	limits = { depth: 64, nodes: 600000 },
): XmlElement {
	const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
	const root: XmlElement = { name: "#document", attrs: {}, children: [] };
	const stack: XmlElement[] = [root];
	let at = 0;
	let nodes = 0;
	const fail = (what: string): never => {
		throw new XmlError(`${what} (позиция ${at})`);
	};
	const top = () => stack[stack.length - 1] as XmlElement;
	const push = (node: XmlNode) => {
		if (++nodes > limits.nodes) fail("Слишком большой файл описания");
		top().children.push(node);
	};
	while (at < text.length) {
		const open = text.indexOf("<", at);
		if (open < 0) {
			const tail = text.slice(at);
			if (tail.trim()) {
				if (stack.length === 1) fail("Текст вне корневого элемента");
				push(decode(tail));
			}
			break;
		}
		if (open > at) {
			const chunk = text.slice(at, open);
			if (stack.length > 1) push(decode(chunk));
			else if (chunk.trim()) fail("Текст вне корневого элемента");
		}
		at = open;
		if (text.startsWith("<!--", at)) {
			const end = text.indexOf("-->", at + 4);
			if (end < 0) fail("Незакрытый комментарий");
			at = end + 3;
			continue;
		}
		if (text.startsWith("<![CDATA[", at)) {
			const end = text.indexOf("]]>", at + 9);
			if (end < 0) fail("Незакрытый CDATA");
			if (stack.length === 1) fail("CDATA вне корневого элемента");
			push(text.slice(at + 9, end));
			at = end + 3;
			continue;
		}
		if (text.startsWith("<?", at)) {
			const end = text.indexOf("?>", at + 2);
			if (end < 0) fail("Незакрытая инструкция");
			at = end + 2;
			continue;
		}
		if (text.startsWith("<!", at)) {
			// DOCTYPE, possibly with an internal subset in [...]: skipped without reading it.
			let depth = 0;
			let i = at + 2;
			for (; i < text.length; i++) {
				const c = text[i];
				if (c === "[") depth++;
				else if (c === "]") depth--;
				else if (c === ">" && depth <= 0) break;
			}
			if (i >= text.length) fail("Незакрытое объявление");
			at = i + 1;
			continue;
		}
		if (text[at + 1] === "/") {
			const end = text.indexOf(">", at);
			if (end < 0) fail("Незакрытый тег");
			const name = local(text.slice(at + 2, end).trim());
			const current = top();
			if (stack.length === 1 || current.name !== name)
				fail(`Неожиданный </${name}>`);
			stack.pop();
			at = end + 1;
			continue;
		}
		// An opening tag with attributes.
		let i = at + 1;
		const nameMatch = /^[^\s/>]+/.exec(text.slice(i, i + 200));
		if (!nameMatch) fail("Пустое имя тега");
		const name = local((nameMatch as RegExpExecArray)[0]);
		i += (nameMatch as RegExpExecArray)[0].length;
		const attrs: Record<string, string> = {};
		let selfClosing = false;
		for (;;) {
			while (i < text.length && /\s/.test(text[i] as string)) i++;
			if (i >= text.length) fail("Незакрытый тег");
			if (text[i] === ">") {
				i++;
				break;
			}
			if (text.startsWith("/>", i)) {
				selfClosing = true;
				i += 2;
				break;
			}
			const attr = /^([^\s=/>]+)\s*=\s*("([^"]*)"|'([^']*)')/.exec(
				text.slice(i, i + 100000),
			);
			if (!attr) fail("Некорректный атрибут");
			const match = attr as RegExpExecArray;
			const key = local(match[1] as string);
			if (!(match[1] as string).startsWith("xmlns"))
				attrs[key] = decode(match[3] ?? match[4] ?? "");
			i += match[0].length;
		}
		const element: XmlElement = { name, attrs, children: [] };
		if (stack.length === 1 && root.children.some((c) => typeof c !== "string"))
			fail("Второй корневой элемент");
		push(element);
		if (!selfClosing) {
			if (stack.length > limits.depth) fail("Слишком глубокая вложенность");
			stack.push(element);
		}
		at = i;
	}
	if (stack.length !== 1) fail("Незакрытый элемент");
	const first = root.children.find(
		(c): c is XmlElement => typeof c !== "string",
	);
	if (!first) fail("Нет корневого элемента");
	return first as XmlElement;
}

export const elements = (node: XmlElement | undefined, name?: string) =>
	(node?.children ?? []).filter(
		(c): c is XmlElement =>
			typeof c !== "string" && (name === undefined || c.name === name),
	);
export const child = (node: XmlElement | undefined, name: string) =>
	elements(node, name)[0];
export function textOf(node: XmlElement | undefined): string {
	if (!node) return "";
	return node.children
		.map((c) => (typeof c === "string" ? c : textOf(c)))
		.join("");
}
