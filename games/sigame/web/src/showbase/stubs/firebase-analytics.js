// Showbase build stub: Firebase Analytics is not used. Logging calls do nothing.
export function getAnalytics() {
	throw new Error('Firebase Analytics is not available in the Showbase build');
}

export function logEvent() { }

export function isSupported() {
	return Promise.resolve(false);
}
