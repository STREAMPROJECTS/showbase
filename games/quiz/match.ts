// Typed answers against the pack's right answers: forgiving about case, ё, punctuation, quotes,
// articles and a typo or two in longer words. The showman always has the last word.

const articles = /^(the|a|an)\s+/;

export function normalize(value: string) {
	return value
		.toLowerCase()
		.replace(/ё/g, "е")
		.replace(/[«»"'`„“”‘’]/g, "")
		.replace(/[^\p{L}\p{N}\s]/gu, " ")
		.replace(/\s+/g, " ")
		.trim()
		.replace(articles, "");
}

function distance(a: string, b: string, limit: number) {
	if (Math.abs(a.length - b.length) > limit) return limit + 1;
	let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
	for (let i = 1; i <= a.length; i++) {
		const row = [i];
		let best = i;
		for (let j = 1; j <= b.length; j++) {
			const cost = a[i - 1] === b[j - 1] ? 0 : 1;
			const value = Math.min(
				(previous[j] as number) + 1,
				(row[j - 1] as number) + 1,
				(previous[j - 1] as number) + cost,
			);
			row.push(value);
			best = Math.min(best, value);
		}
		if (best > limit) return limit + 1;
		previous = row;
	}
	return previous[b.length] as number;
}

/** The forms of one right answer: as written, without brackets, and each «/»-separated variant. */
function variants(answer: string) {
	const out = new Set<string>();
	const add = (value: string) => {
		const n = normalize(value);
		if (n) out.add(n);
	};
	add(answer);
	add(answer.replace(/\([^)]*\)|\[[^\]]*\]/g, " "));
	for (const part of answer.split(/\s*\/\s*|\s+или\s+|\s+or\s+/i))
		add(part.replace(/\([^)]*\)/g, " "));
	return [...out];
}

export function matches(typed: string, right: readonly string[]) {
	const given = normalize(typed);
	if (!given) return false;
	for (const answer of right)
		for (const form of variants(answer)) {
			if (form === given) return true;
			// Digits must match exactly: «1961» is not «1962».
			if (/\d/.test(form) || /\d/.test(given)) continue;
			const limit = form.length >= 12 ? 2 : form.length >= 5 ? 1 : 0;
			if (limit && distance(form, given, limit) <= limit) return true;
			// «Пушкин» for «Александр Пушкин»: a whole last word of the right answer counts.
			const words = form.split(" ");
			if (
				words.length > 1 &&
				given.length >= 4 &&
				given === words[words.length - 1]
			)
				return true;
		}
	return false;
}
