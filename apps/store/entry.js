// Hash routes share one HTML URL. Select the entry state before the body is painted.
if (new URLSearchParams(location.search).has("room")) {
	document.documentElement.dataset.entry = "room";
} else if (location.hash && location.hash !== "#home") {
	document.documentElement.dataset.entry = "route";
}
