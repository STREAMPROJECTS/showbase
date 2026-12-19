/**
 * Some providers let a connection to a foreign server carry a few kilobytes and then freeze it in both directions
 * without closing. The line of this program looks dead, while a new one opens at once and dies the same way.
 * A dead Wi-Fi is different: the next line does not open at once. So is a line that has carried a lot.
 */
export class FreezeWatch {
	private lines = 0;
	private frames = 0;
	private bytes = 0;
	private out = 0;
	private fullAt = 0;
	private proven = false;
	private lostAt = 0;
	/** Short lines are in use already: how such a line ends says nothing about the provider. */
	private settled = false;
	/** One such line is enough: short lines do no harm in an ordinary network, they only cost more requests. */
	get frozen() {
		return this.lines > 0;
	}
	opened(now = Date.now()) {
		if (!this.settled && now - this.lostAt > 8000) this.lines = 0;
		this.frames = this.bytes = this.out = this.fullAt = 0;
		this.proven = false;
	}
	/** A lot has gone out; whether it has arrived, only a later answer tells. */
	sent(size: number, now = Date.now()) {
		this.out += size;
		if (this.out > 65536) this.fullAt ||= now;
	}
	/** The server's own «alive» comes twelve times a minute and is tiny: half an hour of it says as much as 120 frames. */
	heard(size: number, alive = false, now = Date.now()) {
		this.frames += alive ? 1 / 3 : 1;
		this.bytes += size;
		this.proven ||= this.frames > 120 || this.bytes > 65536 || (this.fullAt > 0 && now - this.fullAt > 5000);
		if (this.proven) this.lines = 0;
	}
	/** A line of this program has carried more than such a provider lets through. */
	healthy() {
		this.lines = 0;
		this.settled = false;
	}
	lost(silently: boolean, now = Date.now(), short = false) {
		this.settled = short;
		if (short) return;
		this.lostAt = now;
		if (!silently) this.lines = 0;
		else if (!this.proven) this.lines++;
	}
}
