'use strict';
// Game core: authoritative rules, RAM state, small events, checkpointed persistence.
// Transport-agnostic: everything that touches sockets goes through `hub` (see hub.js).
const {
  DEFAULT_AVATAR, asString, normalizeLobbyId, cleanNickname, cleanAvatarInput, avatarEtag,
  generateLotoCard, flattenCard, generateId, generateLobbyCode, now,
} = require('./util');
const dbRows = require('./rows');
const crypto = require('crypto');
const TOP_SIZE = 10;

const DEFAULTS = {
  checkpointMs: 3000,
  cleanupMs: 60 * 1000,
  waitingPlayerStaleMs: 10 * 60 * 1000,
  finishedLobbyTtlMs: 30 * 60 * 1000,
  abandonedPlayingTtlMs: 6 * 3600 * 1000,
  progressFlushMs: 300,
  userRamTtlMs: 90 * 24 * 3600 * 1000,
  chatKeep: 100,
  chatSend: 50,
  adminToken: '',
};

const err = (code, message, extra) => ({ type: 'error', code, message, ...(extra || {}) });

// Actions that work without an authenticated session: they reveal only public lobby data and change nothing.
const PUBLIC_ACTIONS = new Set(['list_lobbies', 'subscribe_overlay', 'ping', 'get_state', 'resync']);

function makePlayer(userId, status) {
  return { id: userId, status, card: null, cardSet: new Set(), marked: new Set(), joined_at: now(), last_seen: now() };
}

function notPlaying(lobby) {
  return err('not_playing', lobby.status === 'finished' ? 'Раунд закончен. Следующий ведущий начинает кнопкой «Начать игру».' : 'Игра ещё не началась. Ведущий начинает её кнопкой «Начать игру».');
}

function setCard(player, card) {
  player.card = card;
  player.cardSet = new Set(flattenCard(card));
  player.marked = new Set();
}

class GameStore {
  constructor({ storage = null, hub, options = {}, log = console }) {
    this.storage = storage;
    this.hub = hub;
    this.log = log;
    this.opt = { ...DEFAULTS, ...options };
    this.users = new Map();
    this.lobbies = new Map();
    this.codeIndex = new Map(); // code -> lobbyId
    this.dirtyUsers = new Set();
    this.dirtyLobbies = new Set();
    this.dirtyPlayers = new Map(); // lobbyId -> Set<userId>
    this.progressPending = new Map(); // lobbyId -> Map<userId, player>
    this.progressTimer = null;
    this.timers = [];
    this.stats = { actions: 0, marks: 0, marksRejected: 0, snapshots: 0, checkpoints: 0, gamesFinished: 0, identityRejected: 0, unauthenticated: 0 };
    if (this.storage) this.storage.onWriteFailed = (ops) => this.requeueFailed(ops);
  }

  // ------------------------------------------------------------------ lifecycle
  load() {
    if (!this.storage) return;
    const t = now();
    for (const row of this.storage.loadUsersSince(t - this.opt.userRamTtlMs)) this.users.set(row.id, this.userFromRow(row));
    for (const row of this.storage.loadLobbies(t - this.opt.finishedLobbyTtlMs)) {
      const lobby = {
        id: row.id,
        code: row.code,
        name: row.name,
        password: row.password || '',
        admin_id: row.admin_id,
        max_players: Number(row.max_players || 10),
        status: row.status,
        mode: row.mode || 'classic',
        created_at: Number(row.created_at || t),
        started_at: row.started_at || null,
        finished_at: row.finished_at || null,
        updated_at: Number(row.updated_at || t),
        winner_id: row.winner_id || null,
        finishers: row.finishers ? JSON.parse(row.finishers) : null,
        drawn: [],
        drawnSet: new Set(),
        chat: [],
        players: new Map(),
        revision: t,
        progressRev: t,
      };
      try { lobby.drawn = JSON.parse(row.drawn_numbers || '[]').map(Number).filter(Number.isFinite); } catch (_) { lobby.drawn = []; }
      lobby.drawnSet = new Set(lobby.drawn);
      try { lobby.chat = JSON.parse(row.chat || '[]'); } catch (_) { lobby.chat = []; }
      for (const p of this.storage.loadLobbyPlayers(lobby.id)) {
        const player = makePlayer(p.user_id, p.status || 'waiting');
        if (p.card) { try { setCard(player, JSON.parse(p.card)); } catch (_) { /* ignore */ } }
        try { player.marked = new Set(JSON.parse(p.marked || '[]').map(Number).filter((n) => player.cardSet.has(n))); } catch (_) { player.marked = new Set(); }
        player.joined_at = Number(p.joined_at || t);
        player.last_seen = Number(p.last_seen || t);
        lobby.players.set(player.id, player);
        this.getUser(player.id); // make sure the profile is in RAM
      }
      this.lobbies.set(lobby.id, lobby);
      this.codeIndex.set(lobby.code, lobby.id);
    }
    this.log.info(`[store] loaded ${this.users.size} users, ${this.lobbies.size} lobbies`);
  }

  start() {
    this.timers.push(setInterval(() => this.checkpoint('timer'), this.opt.checkpointMs));
    this.timers.push(setInterval(() => this.cleanup(), this.opt.cleanupMs));
    for (const t of this.timers) if (t.unref) t.unref();
  }

  stop() {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    this.flushProgress();
    this.checkpoint('shutdown');
  }

  userFromRow(row) {
    return {
      id: row.id,
      nickname: row.nickname || 'Player',
      avatar: row.avatar || DEFAULT_AVATAR,
      avatar_etag: row.avatar_etag || '',
      games_played: Number(row.games_played || 0),
      games_won: Number(row.games_won || 0),
      total_score: Number(row.total_score || 0),
      created_at: Number(row.created_at || now()),
      last_seen: Number(row.last_seen || now()),
      claimed_at: row.claimed_at ? Number(row.claimed_at) : null,
    };
  }

  // ------------------------------------------------------------------ persistence
  markUserDirty(user) { this.dirtyUsers.add(user.id); }
  markLobbyDirty(lobby) { this.dirtyLobbies.add(lobby.id); }
  markPlayerDirty(lobby, player) {
    let set = this.dirtyPlayers.get(lobby.id);
    if (!set) { set = new Set(); this.dirtyPlayers.set(lobby.id, set); }
    set.add(player.id);
  }

  /**
   * Queues all dirty entities as one write batch (one transaction). With a file database the batch runs in the
   * writer thread, so the main thread only builds plain rows here: no disk I/O on the event loop.
   */
  checkpoint(reason = 'timer') {
    if (!this.storage) { this.dirtyUsers.clear(); this.dirtyLobbies.clear(); this.dirtyPlayers.clear(); return null; }
    if (!this.dirtyUsers.size && !this.dirtyLobbies.size && !this.dirtyPlayers.size) return null;
    const ops = [];
    for (const id of this.dirtyUsers) {
      const u = this.users.get(id);
      if (u) ops.push({ op: 'upsertUser', row: dbRows.user(u) });
    }
    for (const id of this.dirtyLobbies) {
      const l = this.lobbies.get(id);
      if (l) ops.push({ op: 'upsertLobby', row: dbRows.lobby(l) });
    }
    for (const [lobbyId, ids] of this.dirtyPlayers) {
      const l = this.lobbies.get(lobbyId);
      if (!l) continue;
      for (const uid of ids) {
        const p = l.players.get(uid);
        if (p) ops.push({ op: 'upsertPlayer', row: dbRows.player(lobbyId, p) });
      }
    }
    this.dirtyUsers.clear();
    this.dirtyLobbies.clear();
    this.dirtyPlayers.clear();
    if (!ops.length) return null;
    this.stats.checkpoints += 1;
    return this.storage.write(ops, reason) || { rows: ops.length, failed: true };
  }

  /** A failed batch puts its entities back into the dirty sets, so the next checkpoint retries them. */
  requeueFailed(ops) {
    for (const op of ops) {
      if (op.op === 'upsertUser' && this.users.has(op.row.id)) this.dirtyUsers.add(op.row.id);
      else if (op.op === 'upsertLobby' && this.lobbies.has(op.row.id)) this.dirtyLobbies.add(op.row.id);
      else if (op.op === 'upsertPlayer') {
        const l = this.lobbies.get(op.row.lobby_id);
        const p = l ? l.players.get(op.row.user_id) : null;
        if (p) this.markPlayerDirty(l, p);
      }
    }
  }

  // ------------------------------------------------------------------ users
  getUser(id) {
    let user = this.users.get(id);
    if (!user && this.storage) {
      const row = this.storage.getUser(id);
      if (row) { user = this.userFromRow(row); this.users.set(id, user); }
    }
    return user || null;
  }

  ensureUser(userId, nickname, avatar) {
    if (this.opt.twitchProfiles) { nickname = undefined; avatar = undefined; }
    const id = asString(userId);
    if (!id) throw new Error('Missing userId');
    if (id.length > 64) throw new Error('Invalid userId');
    const av = cleanAvatarInput(avatar);
    let user = this.getUser(id);
    let changed = false;
    if (!user) {
      user = { id, nickname: cleanNickname(nickname, id), avatar: DEFAULT_AVATAR, avatar_etag: '', games_played: 0, games_won: 0, total_score: 0, created_at: now(), last_seen: now(), claimed_at: null };
      this.users.set(id, user);
      changed = true;
    }
    const nick = asString(nickname);
    if (nick) {
      const next = cleanNickname(nick, id);
      if (next !== user.nickname) { user.nickname = next; changed = true; }
    }
    if (av !== null && av !== user.avatar) {
      // The default emoji never overwrites an uploaded photo (client sends it before the profile is loaded).
      const keepPhoto = av === DEFAULT_AVATAR && user.avatar.startsWith('data:');
      if (!keepPhoto) {
        user.avatar = av;
        user.avatar_etag = av.startsWith('data:') ? avatarEtag(av) : '';
        changed = true;
      }
    }
    user.last_seen = now();
    if (changed) this.markUserDirty(user);
    return user;
  }

  /** Server-generated public id for a new player (never chosen by the client). */
  newUserId() {
    for (let i = 0; i < 5; i += 1) {
      const id = `u${crypto.randomBytes(12).toString('base64url')}`;
      if (!this.getUser(id)) return id;
    }
    throw new Error('cannot allocate a user id');
  }

  /**
   * Attaches a profile to a new server session: creates it if needed and marks it as claimed, so a legacy
   * profile can be taken over by a browser only once. Persisted before the session row is written.
   */
  claimUser(userId, nickname) {
    const user = this.ensureUser(userId, nickname, undefined);
    if (!user.claimed_at) {
      user.claimed_at = now();
      this.markUserDirty(user);
    }
    this.checkpoint('session_user');
    return user;
  }

  avatarRef(user) {
    if (!user || !user.avatar) return DEFAULT_AVATAR;
    if (user.avatar.startsWith('data:')) return `/api/avatars/${encodeURIComponent(user.id)}?v=${user.avatar_etag}`;
    return user.avatar;
  }

  syncTwitchProfile(userId, profile) {
    const user = this.getUser(userId);
    if (!user || (user.nickname === profile.nickname && user.avatar === profile.avatar)) return;
    user.nickname = cleanNickname(profile.nickname, userId);
    user.avatar = profile.avatar;
    user.avatar_etag = '';
    this.markUserDirty(user);
    this.checkpoint('twitch_profile');
  }

  /** Binary avatar for GET /api/avatars/:id (null when the user has an emoji avatar). */
  avatarBinary(userId) {
    const user = this.getUser(asString(userId));
    if (!user || !user.avatar.startsWith('data:')) return null;
    const comma = user.avatar.indexOf(',');
    const meta = user.avatar.slice(5, comma); // image/png;base64
    const mime = meta.split(';')[0] || 'image/png';
    return { mime, etag: user.avatar_etag, buffer: Buffer.from(user.avatar.slice(comma + 1), 'base64') };
  }

  profileView(user) {
    return {
      id: user.id,
      nickname: user.nickname,
      avatar: this.avatarRef(user),
      games_played: user.games_played,
      games_won: user.games_won,
      total_score: user.total_score,
      created_at: user.created_at,
    };
  }

  // ------------------------------------------------------------------ views
  publicPlayer(lobby, player) {
    const user = this.getUser(player.id);
    return {
      id: player.id,
      nickname: user ? user.nickname : 'Player',
      avatar: this.avatarRef(user),
      games_played: user ? user.games_played : 0,
      games_won: user ? user.games_won : 0,
      status: player.status,
      isAdmin: player.id === lobby.admin_id,
      progress: player.marked.size,
    };
  }

  leaderboard(lobby) {
    const finishes = new Map((lobby.finishers || []).map(f => [f.userId, f]));
    // Showbase: somebody who came after the start waits for the next round and is not in the table of this one.
    const rows = [...lobby.players.values()].filter(p => p.card || lobby.status === 'waiting').map(p => {
      const u = this.getUser(p.id), f = finishes.get(p.id);
      return { id: p.id, nickname: u ? u.nickname : 'Player', avatar: this.avatarRef(u),
        progress: p.marked.size, online: this.hub.isOnline(p.id), rank: f?.rank || null, finishedAt: f?.finishedAt || null };
    });
    // A recorded finish survives leaving or removal from the live participant list.
    for (const f of finishes.values()) if (!lobby.players.has(f.userId)) {
      rows.push({id:f.userId, nickname:f.nickname, avatar:this.avatarRef(this.getUser(f.userId)), progress:15, online:false, rank:f.rank, finishedAt:f.finishedAt});
    }
    return rows.sort((a,b) => (a.rank || Infinity)-(b.rank || Infinity) || b.progress-a.progress || a.id.localeCompare(b.id));
  }

  // Showbase: pages draw ten rows, and every update of a full hall brings only them. With all of the rows in the first
  // message and in every snapshot, 300 players got 15 MB at the start of a round.
  shownLeaderboard(lobby) {
    const rows = this.leaderboard(lobby);
    return lobby.players.size > TOP_SIZE ? rows.slice(0, TOP_SIZE) : rows;
  }

  recordFinish(lobby, player) {
    if (!Array.isArray(lobby.finishers) || lobby.finishers.some(f => f.userId === player.id)) return;
    const user = this.getUser(player.id);
    const finish = { userId:player.id, nickname:user?.nickname || 'Player', rank:lobby.finishers.length+1, finishedAt:now() };
    lobby.finishers.push(finish);
    const message = {id:generateId('msg-'), lobbyId:lobby.id, userId:player.id, nickname:finish.nickname,
      kind:'finish', rank:finish.rank, text:`🏆 ${finish.rank}-е место — карточка закрыта!`, timestamp:finish.finishedAt};
    lobby.chat.push(message);
    if (lobby.chat.length > this.opt.chatKeep) lobby.chat.splice(0,lobby.chat.length-this.opt.chatKeep);
    this.bump(lobby);
    this.markLobbyDirty(lobby);
    this.checkpoint('player_finished');
    this.log.info('[finish]', JSON.stringify({lobbyId:lobby.id, roundStartedAt:lobby.started_at, ...finish}));
    this.hub.broadcastLobby(lobby.id, {type:'chat_message',lobbyId:lobby.id,message:this.chatView(message)});
  }

  chatView(m) {
    return { id: m.id, lobbyId: m.lobbyId, userId: m.userId, nickname: m.nickname, avatar: this.avatarRef(this.getUser(m.userId)), text: m.text, timestamp: m.timestamp, kind: m.kind === 'finish' ? 'finish' : 'user', rank: m.kind === 'finish' ? m.rank : null };
  }

  snapshot(lobby, userId) {
    const players = [];
    for (const p of lobby.players.values()) players.push(this.publicPlayer(lobby, p));
    const me = userId ? lobby.players.get(userId) : null;
    this.stats.snapshots += 1;
    return {
      type: 'state_update',
      leaderboard: this.shownLeaderboard(lobby),
      roundStartedAt: lobby.started_at,
      rankingAvailable: Array.isArray(lobby.finishers),
      revision: lobby.revision,
      version: String(lobby.revision),
      drawn: lobby.drawn,
      all: lobby.drawn,
      isAdmin: lobby.admin_id === userId,
      card: me ? me.card : null,
      markedCells: me ? [...me.marked] : [],
      chat: lobby.chat.slice(-this.opt.chatSend).map((m) => this.chatView(m)),
      lobby: {
        id: lobby.id,
        code: lobby.code,
        name: lobby.name,
        status: lobby.status,
        admin_id: lobby.admin_id,
        max_players: lobby.max_players,
        players,
      },
    };
  }

  adminState(lobby) {
    const players = [];
    for (const p of lobby.players.values()) {
      const user = this.getUser(p.id);
      players.push({ id: p.id, name: user ? user.nickname : 'Player', progress: p.marked.size, online: this.hub.isOnline(p.id), isAdmin: p.id === lobby.admin_id, next: lobby.status !== 'waiting' && !p.card });
    }
    return {
      type: 'admin_state',
      revision: lobby.progressRev,
      lobby: { id: lobby.id, code: lobby.code, name: lobby.name, status: lobby.status, max_players: lobby.max_players },
      drawn: lobby.drawn,
      drawnNumbers: lobby.drawn,
      currentNumber: lobby.drawn.length ? lobby.drawn[lobby.drawn.length - 1] : null,
      players,
    };
  }

  overlayState(lobby) {
    // The stream scene shows who is in the lobby before the round: the latest arrivals and the total.
    const roster = [];
    for (const p of lobby.players.values()) {
      const user = this.getUser(p.id);
      const avatar = user && typeof user.avatar === 'string' && !user.avatar.startsWith('data:') && !user.avatar.startsWith('/') ? user.avatar : '';
      roster.push({ name: user ? user.nickname : 'Игрок', avatar });
    }
    const winner = lobby.winner_id ? this.getUser(lobby.winner_id) : null;
    return {
      type: 'overlay_state',
      revision: lobby.revision,
      status: lobby.status,
      playerCount: roster.length,
      roster: roster.slice(-24),
      winnerName: lobby.status === 'finished' && winner ? winner.nickname : null,
      drawnNumbers: lobby.drawn,
      currentNumber: lobby.drawn.length ? lobby.drawn[lobby.drawn.length - 1] : null,
    };
  }

  listLobbies() {
    return [...this.lobbies.values()]
      .filter((l) => l.status === 'waiting')
      .sort((a, b) => b.created_at - a.created_at)
      .slice(0, 50)
      .map((l) => ({
        id: l.id, code: l.code, name: l.name, admin_id: l.admin_id, max_players: l.max_players, status: l.status,
        players_count: l.players.size, has_password: l.password ? 1 : 0,
      }));
  }

  statsView() {
    const lobbies = [...this.lobbies.values()];
    const users = [...this.users.values()];
    return {
      total_users: this.storage ? this.storage.countUsers() : users.length,
      users_in_ram: users.length,
      total_lobbies: lobbies.length,
      lobbies_waiting: lobbies.filter((l) => l.status === 'waiting').length,
      lobbies_playing: lobbies.filter((l) => l.status === 'playing').length,
      lobbies_finished: lobbies.filter((l) => l.status === 'finished').length,
      games_finished_total: this.storage ? this.storage.countHistory() : this.stats.gamesFinished,
      active_lobbies: lobbies.filter((l) => l.status !== 'finished').map((l) => ({
        id: l.id, code: l.code, name: l.name, status: l.status, players: l.players.size, max_players: l.max_players, created_at: l.created_at,
      })),
      recent_users: users.sort((a, b) => b.last_seen - a.last_seen).slice(0, 20)
        .map((u) => ({ id: u.id, nickname: u.nickname, games_played: u.games_played, games_won: u.games_won, last_seen: u.last_seen })),
    };
  }

  adminDbView() {
    return {
      users: [...this.users.values()].map((u) => ({
        id: u.id, nickname: u.nickname, hasAvatar: u.avatar.startsWith('data:'),
        avatarPreview: u.avatar.startsWith('data:') ? this.avatarRef(u) : u.avatar,
        games_played: u.games_played, games_won: u.games_won, last_seen: u.last_seen, created_at: u.created_at,
      })),
      lobbies: [...this.lobbies.values()].map((l) => ({
        id: l.id, code: l.code, name: l.name, status: l.status, max_players: l.max_players,
        drawn_numbers: l.drawn, created_at: l.created_at, started_at: l.started_at,
        players: [...l.players.values()].map((p) => {
          const u = this.getUser(p.id);
          return { id: p.id, nickname: u ? u.nickname : 'Player', status: p.status, is_admin: p.id === l.admin_id, marked_cells: p.marked.size, last_seen: p.last_seen, online: this.hub.isOnline(p.id) };
        }),
      })),
    };
  }

  // ------------------------------------------------------------------ revision + progress
  bump(lobby) {
    lobby.revision += 1;
    lobby.progressRev += 1;
    lobby.updated_at = now();
  }

  bumpProgress(lobby) {
    lobby.progressRev += 1;
  }

  queueProgress(lobby, player) {

    let m = this.progressPending.get(lobby.id);
    if (!m) { m = new Map(); this.progressPending.set(lobby.id, m); }
    m.set(player.id, player);
    if (!this.progressTimer) {
      this.progressTimer = setTimeout(() => this.flushProgress(), this.opt.progressFlushMs);
      if (this.progressTimer.unref) this.progressTimer.unref();
    }
  }

  publishTop(lobby) {
    if (!lobby.started_at || (lobby.players.size <= TOP_SIZE && !lobby.publishedTop)) return false;
    const leaderboard = this.leaderboard(lobby).slice(0, TOP_SIZE);
    const signature = JSON.stringify(leaderboard);
    if (signature !== lobby.publishedTop) {
      lobby.publishedTop = signature;
      this.hub.broadcastLobby(lobby.id, { type: 'leaderboard_update', lobbyId: lobby.id,
        roundStartedAt: lobby.started_at, rankingAvailable: Array.isArray(lobby.finishers), leaderboard });
    }
    return true;
  }

  flushProgress() {
    if (this.progressTimer) { clearTimeout(this.progressTimer); this.progressTimer = null; }
    for (const [lobbyId, m] of this.progressPending) {
      const lobby = this.lobbies.get(lobbyId);
      if (!lobby) continue;
      const updates = [];
      for (const p of m.values()) updates.push({ id: p.id, progress: p.marked.size, online: this.hub.isOnline(p.id) });
      this.bump(lobby);
      if (!this.publishTop(lobby)) {
        const finishes = new Map((lobby.finishers || []).map(f => [f.userId, f]));
        const rankingUpdates = updates.map(u => ({...u, rank:finishes.get(u.id)?.rank || null, finishedAt:finishes.get(u.id)?.finishedAt || null}));
        this.hub.broadcastLobby(lobbyId, {type:'leaderboard_update', lobbyId, roundStartedAt:lobby.started_at, rankingAvailable:Array.isArray(lobby.finishers), updates:rankingUpdates});
      }
      this.hub.sendToAdmins(lobbyId, { type: 'player_progress', lobbyId, revision: lobby.progressRev, updates });
    }
    this.progressPending.clear();
  }

  // ------------------------------------------------------------------ lobby helpers
  findLobbyByCode(code) {
    const id = this.codeIndex.get(code);
    return id ? this.lobbies.get(id) : null;
  }

  isMember(lobby, userId) {
    return !!userId && (lobby.players.has(userId) || lobby.admin_id === userId);
  }

  deleteLobby(lobby, reason, notify = false) {
    if (notify) {
      const msg = { type: 'left_lobby', lobbyId: lobby.id, reason };
      this.hub.broadcastLobby(lobby.id, msg);
      this.hub.sendToAdmins(lobby.id, { type: 'lobby_closed', lobbyId: lobby.id, reason });
      this.hub.sendToOverlays(lobby.id, { type: 'lobby_closed', lobbyId: lobby.id, reason });
    }
    for (const s of this.hub.lobbySessionList(lobby.id)) this.hub.unbindLobby(s);
    this.lobbies.delete(lobby.id);
    this.codeIndex.delete(lobby.code);
    this.dirtyLobbies.delete(lobby.id);
    this.dirtyPlayers.delete(lobby.id);
    this.progressPending.delete(lobby.id);
    if (this.storage) this.storage.write([{ op: 'deleteLobby', id: lobby.id }], 'delete_lobby');
  }

  removePlayer(lobby, userId, reason, notifyUser = false) {
    const player = lobby.players.get(userId);
    if (!player) return false;
    lobby.players.delete(userId);
    const set = this.dirtyPlayers.get(lobby.id);
    if (set) set.delete(userId);
    if (this.storage) this.storage.write([{ op: 'deletePlayer', lobbyId: lobby.id, userId }], 'remove_player');
    this.bump(lobby);
    if (notifyUser) this.hub.sendToUser(userId, { type: 'left_lobby', lobbyId: lobby.id, reason }, lobby.id);
    for (const s of this.hub.userSessions.get(userId) || []) if (s.lobbyId === lobby.id) this.hub.unbindLobby(s);
    const left = { type: 'player_left', lobbyId: lobby.id, userId, revision: lobby.revision };
    this.hub.broadcastLobby(lobby.id, left, { userId });
    this.hub.sendToAdmins(lobby.id, left);
    this.hub.sendToOverlays(lobby.id, this.overlayState(lobby));
    this.publishTop(lobby);
    return true;
  }

  finishGame(lobby, winner) {
    lobby.status = 'finished';
    lobby.finished_at = now();
    lobby.winner_id = winner.id;
    this.bump(lobby);
    this.markLobbyDirty(lobby);
    const user = this.getUser(winner.id);
    if (user) {
      user.games_won += 1;
      user.total_score += 100;
      this.markUserDirty(user);
    }
    this.stats.gamesFinished += 1;
    this.checkpoint('game_finished');
    if (this.storage) {
      this.storage.write([{ op: 'insertHistory', row: dbRows.history({
        id: generateId('game-'), lobby_id: lobby.id, winner_id: winner.id, players_count: lobby.players.size,
        numbers_drawn: lobby.drawn.length, duration_ms: lobby.started_at ? now() - lobby.started_at : 0, created_at: now(),
      }) }], 'game_history');
    }
    const winnerName = user ? user.nickname : 'Player';
    const won = { type: 'game_won', lobbyId: lobby.id, winnerId: winner.id, winnerName, revision: lobby.revision };
    const finished = { type: 'game_finished', lobbyId: lobby.id, winnerId: winner.id, winnerName, revision: lobby.revision };
    this.hub.broadcastLobby(lobby.id, won);
    this.hub.broadcastLobby(lobby.id, finished);
    this.hub.sendToAdmins(lobby.id, finished);
    this.hub.sendToOverlays(lobby.id, finished);
    this.hub.sendToOverlays(lobby.id, this.overlayState(lobby));
    this.flushProgress();
  }

  /** Authoritative single-cell mark/unmark. Returns mark_ack or error. */
  markCell(lobby, player, rawNumber, wantMarked) {
    const number = Number(rawNumber);
    const current = () => ({ markedCells: [...player.marked], progress: player.marked.size, revision: lobby.revision });
    if (!Number.isInteger(number) || number < 1 || number > 90) { this.stats.marksRejected += 1; return err('bad_number', 'Число должно быть от 1 до 90', current()); }
    if (!player.card) { this.stats.marksRejected += 1; return err('no_card', 'Игра ещё не началась', current()); }
    if (!player.cardSet.has(number)) { this.stats.marksRejected += 1; return err('not_on_card', 'Этого числа нет на вашей карточке', current()); }
    if (wantMarked && !lobby.drawnSet.has(number)) { this.stats.marksRejected += 1; return err('not_drawn', 'Это число ещё не выпало', current()); }
    const has = player.marked.has(number);
    if (has === wantMarked) return { type: 'mark_ack', number, marked: wantMarked, duplicate: true, ...current() };
    if (wantMarked) player.marked.add(number); else player.marked.delete(number);
    player.last_seen = now();
    this.bumpProgress(lobby);
    this.markPlayerDirty(lobby, player);
    this.queueProgress(lobby, player);
    this.stats.marks += 1;
    if (wantMarked && player.cardSet.size === 15 && player.marked.size === 15) this.recordFinish(lobby, player);
    let won = false;
    if (wantMarked && lobby.status === 'playing' && player.cardSet.size > 0 && player.marked.size >= player.cardSet.size) {
      won = true;
      this.finishGame(lobby, player);
    }
    return { type: 'mark_ack', number, marked: wantMarked, won, ...current() };
  }

  // ------------------------------------------------------------------ actions
  /**
   * Entry point for both WebSocket ({type:'api', payload}) and REST (/api/loto).
   * `session` is null for REST calls.
   */
  handleAction(payload, session, ctx = {}) {
    this.stats.actions += 1;
    const action = asString(payload.action || payload.type);
    // Identity comes ONLY from the authenticated server session: session.authUserId for WebSocket (set from the
    // handshake cookie), ctx.actor for REST. A userId inside the payload is a claim that must match, never proof.
    const actor = (session && session.authUserId) || asString(ctx.actor);
    const claimed = asString(payload.userId);
    if (claimed && claimed !== actor) {
      this.stats.identityRejected += 1;
      return actor
        ? err('identity_mismatch', 'userId не совпадает с сессией')
        : err('unauthenticated', 'Нужна сессия: обновите страницу');
    }
    const adminTokenOk = !!this.opt.adminToken && asString(payload.token) === this.opt.adminToken;
    if (!actor && !PUBLIC_ACTIONS.has(action) && !(action === 'subscribe_admin' && adminTokenOk)) {
      this.stats.unauthenticated += 1;
      return err('unauthenticated', 'Нужна сессия: обновите страницу');
    }
    const userId = actor;
    const lobbyId = normalizeLobbyId(payload.lobbyId) || (session ? session.lobbyId : '');
    const nickname = payload.nickname;
    const avatar = payload.avatar;
    this.touchPresence(lobbyId, userId);

    switch (action) {
      case 'auth': {
        const user = this.ensureUser(userId, nickname, avatar);
        if (session) {
          this.hub.bindUser(session, user.id);
          const lobby = lobbyId ? this.lobbies.get(lobbyId) : null;
          if (lobby && this.isMember(lobby, user.id)) {
            const wasBound = session.lobbyId === lobby.id;
            this.hub.bindLobby(session, lobby.id);
            const p = lobby.players.get(user.id);
            if (p && !wasBound) this.queueProgress(lobby, p);
          }
        }
        return { type: 'auth_success', user: { id: user.id, nickname: user.nickname, avatar: this.avatarRef(user), games_played: user.games_played, games_won: user.games_won } };
      }

      case 'get_state':
      case 'resync': {
        const lobby = this.lobbies.get(lobbyId);
        if (!lobby) return err('lobby_not_found', 'Lobby not found');
        if (session && userId && this.isMember(lobby, userId)) {
          const wasBound = session.lobbyId === lobby.id;
          this.hub.bindUser(session, userId);
          this.hub.bindLobby(session, lobby.id);
          const p = lobby.players.get(userId);
          if (p && !wasBound) this.queueProgress(lobby, p);
        }
        const rev = Number(payload.rev ?? payload.revision ?? payload.v ?? payload.version);
        if (action === 'get_state' && Number.isFinite(rev) && rev === lobby.revision) return { type: 'no_change', revision: lobby.revision, version: String(lobby.revision) };
        return this.snapshot(lobby, userId);
      }

      case 'list_lobbies':
        return this.listLobbies();

      case 'create_lobby': {
        const user = this.ensureUser(userId, nickname, avatar);
        const id = generateId('lobby-');
        const maxPlayers = Math.max(2, Math.min(Number(payload.maxPlayers || 10) || 10, 1000));
        const lobby = {
          id,
          code: generateLobbyCode((code) => this.codeIndex.has(code)),
          name: asString(payload.name).slice(0, 60) || 'Loto',
          password: asString(payload.password).slice(0, 60),
          admin_id: user.id,
          max_players: maxPlayers,
          status: 'waiting',
          mode: asString(payload.mode).slice(0, 20) || 'classic',
          created_at: now(),
          started_at: null,
          finished_at: null,
          updated_at: now(),
          winner_id: null,
          drawn: [],
          drawnSet: new Set(),
          chat: [],
          players: new Map(),
          // Revisions start at the epoch in ms, so a revision a client saw before a server restart
          // cannot collide with one issued after it (REST polling would otherwise get a false no_change).
          revision: now(),
          progressRev: now(),
        };
        const host = makePlayer(user.id, 'ready');
        lobby.players.set(user.id, host);
        this.lobbies.set(id, lobby);
        this.codeIndex.set(lobby.code, id);
        this.markLobbyDirty(lobby);
        this.markPlayerDirty(lobby, host);
        this.checkpoint('create_lobby');
        if (session) { this.hub.bindUser(session, user.id); this.hub.bindLobby(session, id); }
        return {
          type: 'lobby_created',
          revision: lobby.revision,
          lobby: {
            id, code: lobby.code, name: lobby.name, adminId: user.id, admin_id: user.id, maxPlayers, max_players: maxPlayers,
            status: lobby.status, players: [this.publicPlayer(lobby, host)],
          },
        };
      }

      case 'join_lobby': {
        const user = this.ensureUser(userId, nickname, avatar);
        const code = asString(payload.code).toUpperCase();
        const lobby = this.findLobbyByCode(code);
        if (!lobby) return err('lobby_not_found', 'Lobby not found');
        const existing = lobby.players.get(user.id);
        if (!existing) {
          // Showbase: one link serves the whole evening. Who comes after the start gets a card with the next round.
          if (lobby.password && lobby.password !== asString(payload.password)) return err('wrong_password', 'Wrong password');
          if (lobby.players.size >= lobby.max_players) return err('lobby_full', 'Lobby is full');
        }
        const player = existing || makePlayer(user.id, 'waiting');
        if (!existing) {
          player.status = 'waiting';
          lobby.players.set(user.id, player);
          this.bump(lobby);
          this.markPlayerDirty(lobby, player);
          const joined = { type: 'player_joined', lobbyId: lobby.id, revision: lobby.revision, player: this.publicPlayer(lobby, player) };
          this.hub.broadcastLobby(lobby.id, joined, { userId: user.id });
          this.hub.sendToAdmins(lobby.id, joined);
          this.hub.sendToOverlays(lobby.id, this.overlayState(lobby));
        }
        player.last_seen = now();
        player.left = false;
        if (session) { this.hub.bindUser(session, user.id); this.hub.bindLobby(session, lobby.id); }
        return { type: 'lobby_joined', lobbyId: lobby.id, isAdmin: lobby.admin_id === user.id, revision: lobby.revision };
      }

      case 'leave_lobby': {
        const lobby = this.lobbies.get(lobbyId);
        if (lobby && userId && lobby.players.has(userId)) {
          if (lobby.players.get(userId).card && (lobby.status === 'playing' || lobby.status === 'finished')) {
            // Keep the dealt card and marks so an authenticated participant can return.
            const player = lobby.players.get(userId);
            player.last_seen = now();
            player.left = true;
            this.markPlayerDirty(lobby, player);
          } else {
            this.removePlayer(lobby, userId, 'left');
          }
          if (lobby.players.size === 0 && lobby.status !== 'playing') this.deleteLobby(lobby, 'empty');
          this.checkpoint('leave_lobby');
        }
        if (session) this.hub.unbindLobby(session);
        return { type: 'left_lobby' };
      }

      case 'close_lobby': {
        const lobby = this.lobbies.get(lobbyId);
        if (!lobby) return err('lobby_not_found', 'Лобби уже закрыто');
        if (lobby.admin_id !== userId) return err('forbidden', 'Закрыть лобби может только ведущий');
        this.deleteLobby(lobby, 'Ведущий закрыл лобби', true);
        this.checkpoint('close_lobby');
        return { type: 'left_lobby' };
      }

      case 'start_game': {
        const lobby = this.lobbies.get(lobbyId);
        if (!lobby) return err('lobby_not_found', 'Lobby not found');
        if (lobby.admin_id !== userId) return err('forbidden', 'Only host can start game');
        lobby.status = 'playing';
        lobby.started_at = Math.max(now(), Number(lobby.started_at || 0) + 1);
        lobby.finishers = [];
        lobby.finished_at = null;
        lobby.winner_id = null;
        lobby.drawn = [];
        lobby.drawnSet = new Set();
        // Showbase: nobody plays for those who have left. A card of theirs would be a lost game in their profile.
        for (const [uid, p] of [...lobby.players]) {
          if (uid === lobby.admin_id || this.hub.hasActiveSocket(lobby.id, uid)) continue;
          if (p.left || now() - (p.last_seen || 0) > this.opt.waitingPlayerStaleMs) this.removePlayer(lobby, uid, 'stale');
        }
        for (const p of lobby.players.values()) {
          setCard(p, generateLotoCard());
          p.status = 'playing';
          const u = this.getUser(p.id);
          if (u) { u.games_played += 1; this.markUserDirty(u); }
          this.markPlayerDirty(lobby, p);
        }
        this.bump(lobby);
        this.markLobbyDirty(lobby);
        this.checkpoint('game_started');
        // Both role-specific start messages already contain current progress for every player.
        this.progressPending.delete(lobby.id);
        const start = { type: 'game_started', lobbyId: lobby.id, revision: lobby.revision,
          roundStartedAt: lobby.started_at, rankingAvailable: true, leaderboard: this.shownLeaderboard(lobby) };
        lobby.publishedTop = lobby.players.size > TOP_SIZE ? JSON.stringify(start.leaderboard) : null;
        // Every connected player receives only their own card.
        for (const s of this.hub.lobbySessionList(lobby.id)) {
          if (s === session) continue;
          const p = s.userId ? lobby.players.get(s.userId) : null;
          this.hub.send(s, { ...start, card: p ? p.card : null, markedCells: [] });
        }
        this.hub.sendToAdmins(lobby.id, { ...this.adminState(lobby), type: 'game_started' });
        this.hub.sendToOverlays(lobby.id, { ...this.overlayState(lobby), type: 'numbers_updated' });
        const host = lobby.players.get(userId);
        return { ...start, card: host ? host.card : null, markedCells: [] };
      }

      case 'draw_number': {
        const lobby = this.lobbies.get(lobbyId);
        if (!lobby) return err('lobby_not_found', 'Lobby not found');
        if (lobby.admin_id !== userId) return err('forbidden', 'Only host can draw numbers');
        // Barrels are drawn only during a round: before «Начать игру» the panel is a preview.
        if (lobby.status !== 'playing') return notPlaying(lobby);
        const number = Number(payload.number);
        if (!Number.isInteger(number) || number < 1 || number > 90) return err('bad_number', 'Number must be between 1 and 90');
        if (!lobby.drawnSet.has(number)) {
          lobby.drawn.push(number);
          lobby.drawnSet.add(number);
          this.bump(lobby);
          this.markLobbyDirty(lobby);
        }
        const msg = { type: 'number_drawn', lobbyId: lobby.id, number, all: lobby.drawn, revision: lobby.revision };
        this.hub.broadcastLobby(lobby.id, msg, { session });
        this.hub.sendToAdmins(lobby.id, msg, { session });
        this.hub.sendToOverlays(lobby.id, { type: 'number_drawn', number, drawnNumbers: lobby.drawn, currentNumber: number, revision: lobby.revision });
        return { ...msg, drawn: lobby.drawn };
      }

      case 'undo_number':
      case 'reset_numbers': {
        const lobby = this.lobbies.get(lobbyId);
        if (!lobby) return err('lobby_not_found', 'Lobby not found');
        if (lobby.admin_id !== userId) return err('forbidden', 'Only host can change numbers');
        if (lobby.status !== 'playing') return notPlaying(lobby);
        if (action === 'reset_numbers') {
          lobby.drawn = [];
        } else {
          const number = Number(payload.number);
          lobby.drawn = Number.isInteger(number) && number > 0 ? lobby.drawn.filter((n) => n !== number) : lobby.drawn.slice(0, -1);
        }
        lobby.drawnSet = new Set(lobby.drawn);
        this.bump(lobby);
        this.markLobbyDirty(lobby);
        let progressChanged = false;
        for (const p of lobby.players.values()) {
          let changed = false;
          for (const n of [...p.marked]) if (!lobby.drawnSet.has(n)) { p.marked.delete(n); changed = true; }
          if (changed) { progressChanged = true; this.markPlayerDirty(lobby, p); this.queueProgress(lobby, p); }
        }
        if (progressChanged) this.bumpProgress(lobby);
        for (const s of this.hub.lobbySessionList(lobby.id)) {
          if (s === session) continue;
          const p = s.userId ? lobby.players.get(s.userId) : null;
          this.hub.send(s, { type: 'numbers_updated', lobbyId: lobby.id, all: lobby.drawn, revision: lobby.revision, markedCells: p ? [...p.marked] : [] });
        }
        const light = { type: 'numbers_updated', lobbyId: lobby.id, all: lobby.drawn, drawnNumbers: lobby.drawn, currentNumber: lobby.drawn.length ? lobby.drawn[lobby.drawn.length - 1] : null, revision: lobby.revision };
        this.hub.sendToAdmins(lobby.id, light, { session });
        this.hub.sendToOverlays(lobby.id, light);
        const me = lobby.players.get(userId);
        return { ...light, drawn: lobby.drawn, markedCells: me ? [...me.marked] : [] };
      }

      case 'chat_message': {
        const lobby = this.lobbies.get(lobbyId);
        if (!lobby) return { type: 'success' };
        if (!this.isMember(lobby, userId)) return err('forbidden', 'Not in this lobby');
        const user = this.ensureUser(userId, nickname, avatar);
        const text = asString(payload.text).slice(0, 500);
        if (!text) return err('empty', 'Empty message');
        const message = { id: generateId('msg-'), lobbyId: lobby.id, userId: user.id, nickname: user.nickname, text, timestamp: now() };
        lobby.chat.push(message);
        if (lobby.chat.length > this.opt.chatKeep) lobby.chat.splice(0, lobby.chat.length - this.opt.chatKeep);
        this.bump(lobby);
        this.markLobbyDirty(lobby);
        const view = this.chatView(message);
        this.hub.broadcastLobby(lobby.id, { type: 'chat_message', lobbyId: lobby.id, message: view }, { session });
        return { type: 'chat_message', message: view };
      }

      case 'delete_chat_message': {
        const lobby = this.lobbies.get(lobbyId);
        if (!lobby) return err('lobby_not_found', 'Лобби не найдено');
        if (lobby.admin_id !== userId) return err('forbidden', 'Только создатель может удалять сообщения');
        const index = lobby.chat.findIndex(message => message.id === payload.messageId);
        if (index < 0) return err('not_found', 'Сообщение уже удалено');
        lobby.chat.splice(index, 1);
        this.bump(lobby);
        this.markLobbyDirty(lobby);
        this.checkpoint('chat_delete');
        const event = { type: 'chat_deleted', lobbyId, messageId: payload.messageId };
        this.hub.broadcastLobby(lobbyId, event, { session });
        return event;
      }
      case 'clear_chat': {
        const lobby = this.lobbies.get(lobbyId);
        if (!lobby) return err('lobby_not_found', 'Lobby not found');
        if (lobby.admin_id !== userId) return err('forbidden', 'Only host can clear chat');
        lobby.chat = [];
        this.bump(lobby);
        this.markLobbyDirty(lobby);
        this.hub.broadcastLobby(lobby.id, { type: 'chat_cleared', lobbyId: lobby.id }, { session });
        return { type: 'chat_cleared', lobbyId: lobby.id };
      }

      case 'update_profile': {
        if (this.opt.twitchProfiles) return err('profile_locked', 'Профиль управляется через Twitch');
        const user = this.ensureUser(userId, payload.nickname || nickname, payload.avatar || avatar);
        for (const lobby of this.lobbies.values()) {
          const p = lobby.players.get(user.id);
          if (!p) continue;
          const msg = { type: 'player_updated', lobbyId: lobby.id, player: this.publicPlayer(lobby, p) };
          this.hub.broadcastLobby(lobby.id, msg, { session });
          this.hub.sendToAdmins(lobby.id, msg);
          this.publishTop(lobby);
        }
        return { type: 'profile_updated', profile: { id: user.id, nickname: user.nickname, avatar: this.avatarRef(user), games_played: user.games_played, games_won: user.games_won } };
      }

      case 'mark_cell': {
        const lobby = this.lobbies.get(lobbyId);
        const player = lobby ? lobby.players.get(userId) : null;
        if (!lobby || !player) return err('not_in_lobby', 'Player not found in lobby');
        if (session) { this.hub.bindUser(session, userId); this.hub.bindLobby(session, lobby.id); }
        // Single-cell form: { number } or { cell }, optional { marked: false } to unmark.
        const single = payload.cell !== undefined && payload.cell !== null ? payload.cell : payload.number;
        if (single !== undefined && single !== null) {
          const wantMarked = payload.marked === undefined ? true : !!payload.marked;
          return this.markCell(lobby, player, single, wantMarked);
        }
        if (Array.isArray(payload.cells)) {
          // Legacy clients send their whole set; every number is still validated one by one.
          const desired = new Set(payload.cells.map(Number).filter((n) => Number.isInteger(n)));
          let last = null;
          for (const n of desired) if (!player.marked.has(n)) last = this.markCell(lobby, player, n, true);
          for (const n of [...player.marked]) if (!desired.has(n)) last = this.markCell(lobby, player, n, false);
          return last && last.type === 'mark_ack' ? last : { type: 'mark_ack', number: null, marked: null, markedCells: [...player.marked], progress: player.marked.size, revision: lobby.revision, rejected: last ? last.code : undefined };
        }
        return err('bad_request', 'number is required');
      }

      case 'subscribe_admin': {
        const lobby = this.lobbies.get(lobbyId);
        if (!lobby) return err('lobby_not_found', 'Lobby not found');
        const tokenOk = this.opt.adminToken && asString(payload.token) === this.opt.adminToken;
        if (lobby.admin_id !== userId && !tokenOk) return err('forbidden', 'Only host can open admin panel');
        if (session) this.hub.setRole(session, 'admin', lobby.id);
        return this.adminState(lobby);
      }

      case 'subscribe_overlay': {
        const lobby = this.lobbies.get(lobbyId);
        if (!lobby) return err('lobby_not_found', 'Lobby not found');
        if (session) this.hub.setRole(session, 'overlay', lobby.id);
        return this.overlayState(lobby);
      }

      case 'ping':
        return { type: 'pong', t: now() };

      default:
        return err('unknown_action', 'Unknown action');
    }
  }

  // ------------------------------------------------------------------ REST-only views
  getAdminState(lobbyId, userId, token, rev) {
    const lobby = this.lobbies.get(normalizeLobbyId(lobbyId));
    if (!lobby) return err('lobby_not_found', 'Lobby not found');
    const tokenOk = this.opt.adminToken && token === this.opt.adminToken;
    if (lobby.admin_id !== asString(userId) && !tokenOk) return err('forbidden', 'Only host can open admin panel');
    if (Number.isFinite(rev) && rev === lobby.progressRev) return { type: 'no_change', revision: lobby.progressRev };
    return this.adminState(lobby);
  }

  getOverlayState(lobbyId, rev) {
    const lobby = this.lobbies.get(normalizeLobbyId(lobbyId));
    if (!lobby) return err('lobby_not_found', 'Lobby not found');
    if (Number.isFinite(rev) && rev === lobby.revision) return { type: 'no_change', revision: lobby.revision };
    return this.overlayState(lobby);
  }

  // ------------------------------------------------------------------ admin ops (db.html)
  adminDeleteLobby(lobbyId) {
    const lobby = this.lobbies.get(lobbyId);
    if (!lobby) return false;
    this.deleteLobby(lobby, 'Лобби удалено администратором', true);
    return true;
  }

  adminDeleteUser(userId) {
    const user = this.users.get(userId) || (this.storage && this.storage.getUser(userId) ? { id: userId } : null);
    if (!user) return false;
    for (const lobby of this.lobbies.values()) if (lobby.players.has(userId)) this.removePlayer(lobby, userId, 'Удалено администратором', true);
    this.users.delete(userId);
    this.dirtyUsers.delete(userId);
    if (this.storage) this.storage.write([{ op: 'deleteUser', id: userId }], 'delete_user');
    return true;
  }

  adminResetStats(userId) {
    const user = this.getUser(userId);
    if (!user) return null;
    user.games_played = 0;
    user.games_won = 0;
    user.total_score = 0;
    this.markUserDirty(user);
    this.checkpoint('reset_stats');
    return { id: user.id, nickname: user.nickname };
  }

  adminKick(lobbyId, userId) {
    const lobby = this.lobbies.get(lobbyId);
    if (!lobby) return false;
    const ok = this.removePlayer(lobby, userId, 'Вас исключил администратор', true);
    if (ok) this.checkpoint('kick');
    return ok;
  }

  /** Removes exactly the given lobbies (with their game history) and users (with their sessions). */
  adminPurge({ userIds = [], lobbyIds = [] } = {}) {
    const deletedLobbies = [];
    for (const id of lobbyIds) {
      const lobby = this.lobbies.get(id);
      if (lobby) {
        this.deleteLobby(lobby, 'Лобби удалено администратором', true);
        deletedLobbies.push(id);
      } else if (this.storage) {
        this.storage.write([{ op: 'deleteLobby', id }], 'purge_lobby');
      }
      if (this.storage) this.storage.write([{ op: 'deleteLobbyHistory', id }], 'purge_history');
    }
    const deletedUsers = [];
    for (const id of userIds) if (this.adminDeleteUser(id)) deletedUsers.push(id);
    this.checkpoint('purge');
    return { deletedLobbies, deletedUsers };
  }

  adminResetAll() {
    for (const lobby of [...this.lobbies.values()]) this.deleteLobby(lobby, 'Сервер сброшен администратором', true);
    this.users.clear();
    this.dirtyUsers.clear();
    this.dirtyLobbies.clear();
    this.dirtyPlayers.clear();
    if (this.storage) this.storage.write([{ op: 'resetAll' }], 'reset_all');
  }

  // ------------------------------------------------------------------ housekeeping
  touchPresence(lobbyId, userId) {
    if (!userId) return;
    const user = this.users.get(userId);
    if (user) user.last_seen = now();
    if (lobbyId) {
      const lobby = this.lobbies.get(lobbyId);
      const player = lobby ? lobby.players.get(userId) : null;
      if (player) player.last_seen = now();
    }
  }

  /** Called by the transport when a socket closes. */
  onSessionClosed(session) {
    if (!session.userId) return;
    const user = this.users.get(session.userId);
    if (user) { user.last_seen = now(); this.markUserDirty(user); }
    if (session.lobbyId) {
      const lobby = this.lobbies.get(session.lobbyId);
      const player = lobby ? lobby.players.get(session.userId) : null;
      if (player) {
        player.last_seen = now();
        this.markPlayerDirty(lobby, player);
        if (!this.hub.hasActiveSocket(lobby.id, session.userId)) this.queueProgress(lobby, player);
      }
    }
  }

  cleanup() {
    const t = now();
    for (const lobby of [...this.lobbies.values()]) {
      if (lobby.status === 'waiting') {
        for (const [uid, p] of [...lobby.players]) {
          const lastSeen = p.last_seen || p.joined_at || lobby.created_at;
          if (!this.hub.hasActiveSocket(lobby.id, uid) && t - lastSeen > this.opt.waitingPlayerStaleMs) this.removePlayer(lobby, uid, 'stale');
        }
      }
      if (lobby.players.size === 0) { this.deleteLobby(lobby, 'empty'); continue; }
      if (lobby.status === 'finished') {
        const finishedAt = lobby.finished_at || lobby.updated_at || lobby.started_at || lobby.created_at;
        if (t - finishedAt > this.opt.finishedLobbyTtlMs) this.deleteLobby(lobby, 'finished_ttl');
        continue;
      }
      // A game nobody is connected to and nothing happened in for hours (the old version kept these forever).
      if (lobby.status === 'playing' && !this.hub.lobbySessions.has(lobby.id) && !this.hub.adminSessions.has(lobby.id)) {
        const lastActivity = Math.max(lobby.updated_at || 0, lobby.started_at || 0);
        if (t - lastActivity > this.opt.abandonedPlayingTtlMs) this.deleteLobby(lobby, 'abandoned');
      }
    }
    for (const [uid, u] of this.users) {
      if (t - u.last_seen > this.opt.userRamTtlMs && !this.dirtyUsers.has(uid) && !this.userInAnyLobby(uid)) this.users.delete(uid);
    }
  }

  userInAnyLobby(userId) {
    for (const lobby of this.lobbies.values()) if (lobby.players.has(userId)) return true;
    return false;
  }
}

module.exports = { GameStore, makePlayer, setCard };
