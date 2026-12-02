// The pilot limit includes accepted and pending sockets. Reserve seats for Host reconnection.
export function canAdmitSocket(isHost: boolean, total: number, hostSockets: number) {
	if (total >= 48) return false;
	return isHost ? hostSockets < 3 : total - hostSockets < 45;
}
