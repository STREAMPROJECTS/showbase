// Hash routes share one HTML URL. Select the entry state before the body is painted.
if (new URLSearchParams(location.search).has("room")) {
	document.documentElement.dataset.entry = "room";
} else if (location.hash === "#home") {
	history.replaceState(history.state, "", location.pathname + location.search);
} else if (location.hash) {
	document.documentElement.dataset.entry = "route";
}
