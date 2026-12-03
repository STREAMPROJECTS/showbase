import { createHash } from "node:crypto";

const limit = 1024 * 1024;
const releaseBase =
	"https://github.com/STREAMPROJECTS/showbase/releases/download/";

export function readPackage(game, bytes) {
	const expected = game.externalPackage;
	if (bytes.length !== expected.bytes || bytes.length > limit)
		throw Error("Размер пакета не соответствует манифесту Host");
	if (createHash("sha256").update(bytes).digest("hex") !== expected.sha256)
		throw Error("Нарушена целостность пакета");
	const { format, manifest, files } = JSON.parse(bytes.toString("utf8"));
	if (
		format !== 1 ||
		manifest?.id !== game.id ||
		manifest.version !== game.version ||
		manifest.sdkVersion !== 1 ||
		manifest.manifestVersion !== 1 ||
		!files ||
		Object.keys(files).length !== game.files.length ||
		!game.files.every(
			(f) => Object.hasOwn(files, f.name) && typeof files[f.name] === "string",
		)
	)
		throw Error("Пакет несовместим с этой версией Host");
	return files;
}

// The installed Host supplies all coordinates and pins. IPC never supplies a URL.
export async function fetchPackage(game, request = fetch) {
	const { releaseTag, filename, bytes } = game.externalPackage;
	if (
		!/^v\d+\.\d+\.\d+$/.test(releaseTag) ||
		!/^[a-z0-9.-]+\.showbase$/.test(filename) ||
		!Number.isSafeInteger(bytes) ||
		bytes < 1 ||
		bytes > limit
	)
		throw Error("Отсутствует проверенная загрузка этой сборки");
	const options = {
		redirect: "manual",
		credentials: "omit",
		signal: AbortSignal.timeout(20000),
	};
	let res = await request(releaseBase + releaseTag + "/" + filename, options);
	if ([301, 302, 303, 307, 308].includes(res.status)) {
		const location = res.headers.get("location");
		await res.body?.cancel();
		const to = location && URL.parse(location);
		if (
			!to ||
			to.origin !== "https://release-assets.githubusercontent.com" ||
			to.username ||
			to.password
		)
			throw Error("Неизвестный адрес загрузки пакета");
		res = await request(to.href, options);
	}
	if (res.status !== 200 || !res.body) {
		await res.body?.cancel();
		throw Error("Файл игры недоступен в выпуске Showbase");
	}
	const chunks = [];
	let size = 0;
	for await (const chunk of res.body) {
		size += chunk.length;
		if (size > bytes)
			throw Error("Размер пакета не соответствует манифесту Host");
		chunks.push(chunk);
	}
	return readPackage(game, Buffer.concat(chunks, size));
}
