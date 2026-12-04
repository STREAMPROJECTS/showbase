'use strict';
// Plain, SQLite-bindable rows built from RAM entities on the main thread.
// They are cheap to structured-clone into the writer thread (no Maps, Sets or undefined values).

const v = (x) => (x === undefined || x === null ? null : (typeof x === 'boolean' ? (x ? 1 : 0) : x));

function user(u) {
  return {
    id: u.id,
    nickname: u.nickname,
    avatar: v(u.avatar),
    avatar_etag: v(u.avatar_etag),
    games_played: Math.round(u.games_played || 0),
    games_won: Math.round(u.games_won || 0),
    total_score: Math.round(u.total_score || 0),
    created_at: v(u.created_at),
    last_seen: v(u.last_seen),
    claimed_at: v(u.claimed_at),
  };
}

function lobby(l) {
  return {
    id: l.id,
    code: l.code,
    name: l.name,
    password: l.password || null,
    admin_id: l.admin_id,
    max_players: Math.round(l.max_players || 0),
    status: l.status,
    mode: l.mode || 'classic',
    created_at: v(l.created_at),
    started_at: v(l.started_at),
    finished_at: v(l.finished_at),
    updated_at: v(l.updated_at),
    drawn_numbers: JSON.stringify(l.drawn || []),
    chat: JSON.stringify(l.chat || []),
    winner_id: v(l.winner_id),
    finishers: Array.isArray(l.finishers) ? JSON.stringify(l.finishers) : null,
  };
}

function player(lobbyId, p) {
  return {
    lobby_id: lobbyId,
    user_id: p.id,
    status: p.status || 'waiting',
    card: p.card ? JSON.stringify(p.card) : null,
    marked: JSON.stringify([...(p.marked || [])]),
    joined_at: v(p.joined_at),
    last_seen: v(p.last_seen),
  };
}

function history(h) {
  return {
    id: h.id,
    lobby_id: h.lobby_id,
    winner_id: v(h.winner_id),
    players_count: Math.round(h.players_count || 0),
    numbers_drawn: Math.round(h.numbers_drawn || 0),
    duration_ms: Math.round(h.duration_ms || 0),
    created_at: v(h.created_at),
  };
}

module.exports = { user, lobby, player, history };
