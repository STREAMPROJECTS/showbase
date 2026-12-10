// Showbase build stub: SignalR is not used; messages go through window.showbaseSigame.
const NOT_AVAILABLE = 'SignalR is not available in the Showbase build';

export class HubConnectionBuilder {
	constructor() {
		throw new Error(NOT_AVAILABLE);
	}
}

export const HubConnectionState = {
	Disconnected: 'Disconnected',
	Connecting: 'Connecting',
	Connected: 'Connected',
	Disconnecting: 'Disconnecting',
	Reconnecting: 'Reconnecting',
};

export const LogLevel = { Trace: 0, Debug: 1, Information: 2, Warning: 3, Error: 4, Critical: 5, None: 6 };

export const HttpTransportType = { None: 0, WebSockets: 1, ServerSentEvents: 2, LongPolling: 4 };
