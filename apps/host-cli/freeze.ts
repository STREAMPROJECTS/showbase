/**
 * Some providers let a connection to a foreign server carry a few kilobytes and then freeze it in both directions
 * without closing. The line of this program looks dead, while a new one opens at once and dies the same way.
 * A dead Wi-Fi is different: the next line does not open at once. So is a line that has carried a lot.
 */
export class FreezeWatch {
	private lines = 0;
	private frames = 0;
	private bytes = 0;
	private lostAt = 0;
	/** Two such lines in a row. */
	get frozen() {
		return this.lines >= 2;
	}
	opened(now = Date.now()) {
		if (now - this.lostAt > 8000) this.lines = 0;
		this.frames = this.bytes = 0;
	}
	heard(size: number) {
		this.frames++;
		this.bytes += size;
		if (this.frames > 120 || this.bytes > 65536) this.lines = 0;
	}
	lost(silently: boolean, now = Date.now()) {
		this.lostAt = now;
		if (!silently) this.lines = 0;
		else if (this.frames <= 120 && this.bytes <= 65536) this.lines++;
	}
}
