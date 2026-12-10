import JoinGame2Result from './contracts/JoinGame2Result';

/** Re-joining the game after a reconnect was refused. Kept apart from SIHostClient so it does not pull SignalR in. */
export class ReconnectError extends Error {
	constructor(public result: JoinGame2Result) {
		super(result);
		this.name = 'ReconnectError';
	}
}

export default ReconnectError;
