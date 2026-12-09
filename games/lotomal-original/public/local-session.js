// The desktop issues one short-lived launch grant. Each role has its own loopback origin.
const labSession = (async () => {
	const grant = new URLSearchParams(location.hash.slice(1)).get("launch");
	if (!grant) return sessionStorage.getItem("labSession");
	sessionStorage.clear();
	history.replaceState(null, "", location.pathname + location.search);
	const response = await fetch("/api/launch", {
		method: "POST",
		credentials: "omit",
		headers: { Authorization: "Bearer " + grant },
	});
	if (!response.ok) {
		sessionStorage.removeItem("labSession");
		return null;
	}
	const { session } = await response.json();
	sessionStorage.setItem("labSession", session);
	return session;
})();
window.labFetch = async (path, options = {}) => {
	const url = new URL(path, location.origin);
	if (url.origin !== location.origin || !url.pathname.startsWith("/api/"))
		throw Error("Только локальный Host");
	const session = await labSession;
	if (!session) throw Error("Снова откройте экран из Showbase Host");
	return fetch(url, {
		...options,
		credentials: "omit",
		redirect: "error",
		headers: { ...options.headers, Authorization: "Bearer " + session },
	});
};
window.labSocket = async () => {
	return new WebSocket("ws://" + location.host + "/room", [
		"lotomal",
		await labSession,
	]);
};
// In Showbase the pages ask through Showbase's own dialog (showbase-session.js); the local lab keeps the browser's.
window.sbConfirm = (text) => Promise.resolve(window.confirm(String(text)));
