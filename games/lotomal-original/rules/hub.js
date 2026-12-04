'use strict';
// WebSocket session registry with O(1) lookups by lobby / user / role.
// Every broadcast serializes the message exactly once.

const OPEN = 1;
const TEXT_FRAME = { binary: false }; // a Buffer sent with this option still goes out as a text frame
const MAX_BUFFERED_BYTES = 1024 * 1024;

class Session {
  constructor(ws, id, remote = '') {
    this.ws = ws;
    this.id = id;
    this.remote = remote;
    this.userId = '';
    this.lobbyId = '';
    this.role = 'player';   // 'player' | 'admin' | 'overlay'
    this.roleLobbyId = '';
    this.connectedAt = Date.now();
    this.alive = true;
    this.tokens = 40;       // rate limiting bucket
    this.tokensAt = Date.now();
  }
}

class Hub {
  constructor() {
    this.sessions = new Set();
    this.lobbySessions = new Map();   // lobbyId -> Set<Session>
    this.userSessions = new Map();    // userId  -> Set<Session>
    this.adminSessions = new Map();   // lobbyId -> Set<Session>
    this.overlaySessions = new Map(); // lobbyId -> Set<Session>
    this.stats = { msgsOut: 0, bytesOut: 0, msgsIn: 0, bytesIn: 0, sendErrors: 0, slowClientDisconnects: 0, broadcasts: 0, httpResponses: 0, httpBytesOut: 0 };
  }

  static addTo(map, key, session) {
    let set = map.get(key);
    if (!set) { set = new Set(); map.set(key, set); }
    set.add(session);
  }

  static removeFrom(map, key, session) {
    const set = map.get(key);
    if (!set) return;
    set.delete(session);
    if (set.size === 0) map.delete(key);
  }

  add(session) { this.sessions.add(session); }

  remove(session) {
    this.sessions.delete(session);
    this.unbindLobby(session);
    if (session.userId) Hub.removeFrom(this.userSessions, session.userId, session);
    this.clearRole(session);
    session.userId = '';
  }

  bindUser(session, userId) {
    if (!session || !userId || session.userId === userId) return;
    if (session.userId) Hub.removeFrom(this.userSessions, session.userId, session);
    session.userId = userId;
    Hub.addTo(this.userSessions, userId, session);
  }

  bindLobby(session, lobbyId) {
    if (!session || !lobbyId || session.lobbyId === lobbyId) return;
    this.unbindLobby(session);
    session.lobbyId = lobbyId;
    Hub.addTo(this.lobbySessions, lobbyId, session);
  }

  unbindLobby(session) {
    if (!session || !session.lobbyId) return;
    Hub.removeFrom(this.lobbySessions, session.lobbyId, session);
    session.lobbyId = '';
  }

  setRole(session, role, lobbyId) {
    this.clearRole(session);
    session.role = role;
    session.roleLobbyId = lobbyId;
    const map = role === 'admin' ? this.adminSessions : role === 'overlay' ? this.overlaySessions : null;
    if (map) Hub.addTo(map, lobbyId, session);
  }

  clearRole(session) {
    if (session.role === 'admin') Hub.removeFrom(this.adminSessions, session.roleLobbyId, session);
    if (session.role === 'overlay') Hub.removeFrom(this.overlaySessions, session.roleLobbyId, session);
    session.role = 'player';
    session.roleLobbyId = '';
  }

  // ---- sending ----
  // Broadcasts encode the JSON once; ws frames the same Buffer for every socket without re-encoding it.
  sendRaw(session, data, bytes) {
    const ws = session.ws;
    if (!ws || ws.readyState !== OPEN) return false;
    const size = bytes !== undefined ? bytes : Buffer.byteLength(data);
    if ((ws.bufferedAmount || 0) + size > MAX_BUFFERED_BYTES) {
      this.stats.slowClientDisconnects += 1;
      session.disconnectReason = 'outgoing_buffer_limit';
      try { ws.terminate(); } catch (_) { /* close/error removes the session */ }
      return false;
    }
    try {
      if (typeof data === 'string') ws.send(data);
      else ws.send(data, TEXT_FRAME);
      this.stats.msgsOut += 1;
      this.stats.bytesOut += bytes !== undefined ? bytes : Buffer.byteLength(data);
      return true;
    } catch (_) {
      this.stats.sendErrors += 1;
      return false;
    }
  }

  send(session, msg) {
    if (!session) return false;
    return this.sendRaw(session, typeof msg === 'string' ? msg : JSON.stringify(msg));
  }

  sendSet(set, msg, exclude) {
    if (!set || set.size === 0) return 0;
    const buf = Buffer.from(typeof msg === 'string' ? msg : JSON.stringify(msg));
    let n = 0;
    for (const s of set) {
      if (exclude && (s === exclude.session || (exclude.userId && s.userId === exclude.userId))) continue;
      if (this.sendRaw(s, buf, buf.length)) n += 1;
    }
    this.stats.broadcasts += 1;
    return n;
  }

  broadcastLobby(lobbyId, msg, exclude) { return this.sendSet(this.lobbySessions.get(lobbyId), msg, exclude); }
  sendToAdmins(lobbyId, msg, exclude) { return this.sendSet(this.adminSessions.get(lobbyId), msg, exclude); }
  sendToOverlays(lobbyId, msg, exclude) { return this.sendSet(this.overlaySessions.get(lobbyId), msg, exclude); }

  sendToUser(userId, msg, lobbyId = '') {
    const set = this.userSessions.get(userId);
    if (!set) return 0;
    const str = typeof msg === 'string' ? msg : JSON.stringify(msg);
    let n = 0;
    for (const s of set) {
      if (lobbyId && s.lobbyId !== lobbyId) continue;
      if (this.sendRaw(s, str)) n += 1;
    }
    return n;
  }

  /** Iterate the sessions bound to a lobby (players + host game client). */
  lobbySessionList(lobbyId) {
    const set = this.lobbySessions.get(lobbyId);
    return set ? [...set] : [];
  }

  hasActiveSocket(lobbyId, userId) {
    const set = this.userSessions.get(userId);
    if (!set) return false;
    for (const s of set) if (s.lobbyId === lobbyId && s.ws.readyState === OPEN) return true;
    return false;
  }

  isOnline(userId) {
    const set = this.userSessions.get(userId);
    if (!set) return false;
    for (const s of set) if (s.ws.readyState === OPEN) return true;
    return false;
  }

  hasAdmins(lobbyId) {
    const set = this.adminSessions.get(lobbyId);
    return !!set && set.size > 0;
  }

  /** Token bucket: 40 burst, 20 msgs/s sustained per socket. */
  takeToken(session, cost = 1) {
    const t = Date.now();
    const refill = ((t - session.tokensAt) / 1000) * 20;
    if (refill > 0) {
      session.tokens = Math.min(40, session.tokens + refill);
      session.tokensAt = t;
    }
    if (session.tokens < cost) return false;
    session.tokens -= cost;
    return true;
  }

  counts() {
    let admin = 0;
    let overlay = 0;
    for (const set of this.adminSessions.values()) admin += set.size;
    for (const set of this.overlaySessions.values()) overlay += set.size;
    return { total: this.sessions.size, players: this.sessions.size - admin - overlay, admin, overlay, lobbiesWithSessions: this.lobbySessions.size };
  }
}

module.exports = { Hub, Session };
