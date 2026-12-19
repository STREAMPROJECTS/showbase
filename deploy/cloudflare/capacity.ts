// Accepted and pending sockets of one room. Everybody enters through the server and most leave it for a direct
// channel within seconds; the rest play here. Seats are reserved for the Host and its reconnection.
export const guestSeats = 1000;
const hostSeats = 3;
export function canAdmitSocket(isHost: boolean, total: number, hostSockets: number) {
	return isHost ? hostSockets < hostSeats : total - hostSockets < guestSeats;
}
