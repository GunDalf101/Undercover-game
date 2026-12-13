const crypto = require('crypto');
const themes = require('./themes');

function newId() {
  return crypto.randomBytes(6).toString('hex');
}
function newToken() {
  return crypto.randomBytes(16).toString('hex');
}
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function cleanNickname(nickname) {
  const n = typeof nickname === 'string' ? nickname.trim().slice(0, 20) : '';
  return n || 'Player';
}

function suggestedUndercoverCount(playerCount) {
  return playerCount >= 7 ? 2 : 1;
}

const PHASES = {
  LOBBY: 'lobby',
  REVEAL: 'reveal',
  DESCRIBE: 'describe',
  VOTE: 'vote',
  RESOLUTION: 'resolution',
  ENDED: 'ended',
};

class Room {
  constructor(code) {
    this.code = code;
    this.createdAt = Date.now();
    this.lastActivity = Date.now();
    this.phase = PHASES.LOBBY;
    this.players = new Map(); // playerId -> Player
    this.hostId = null;
    this.config = {
      themeId: null,
      undercoverCount: null, // null = auto (suggested for the player count)
    };
    this.round = 0;
    this.currentPair = null; // {index, civilian, undercover}
    this.usedPairsByTheme = new Map(); // themeId -> Set of pair indices already played in this room
    this.departed = []; // players who left/were kicked mid-game, kept for the final reveal
    this.speakingOrder = []; // playerIds
    this.votes = new Map(); // voterId -> targetId
    this.voteRound = 'main'; // 'main' or 'runoff'
    this.runoffCandidates = null; // Set of playerIds during runoff
    this.tieCount = 0;
    this.lastElimination = null; // {playerId, role}
    this.winner = null; // 'civilians' | 'undercovers'
    this.reveal = null; // [{playerId, role, word}]
  }

  touch() {
    this.lastActivity = Date.now();
  }

  // ---------- player management ----------
  addPlayer(nickname, socketId) {
    const id = newId();
    const token = newToken();
    const player = {
      id,
      token,
      nickname: cleanNickname(nickname),
      socketId,
      connected: true,
      alive: true,
      role: null,
      word: null,
    };
    this.players.set(id, player);
    if (!this.hostId) this.hostId = id;
    this.touch();
    return player;
  }

  rebind(playerId, token, socketId) {
    const p = this.players.get(playerId);
    if (!p || p.token !== token) return null;
    p.socketId = socketId;
    p.connected = true;
    this.touch();
    return p;
  }

  markDisconnected(socketId) {
    for (const p of this.players.values()) {
      if (p.socketId === socketId) {
        p.socketId = null;
        p.connected = false;
        this.touch();
        return p;
      }
    }
    return null;
  }

  removePlayer(playerId) {
    const p = this.players.get(playerId);
    if (!p) return null;
    if (this.isInGame() && p.role) {
      this.departed.push({ playerId: p.id, nickname: p.nickname, role: p.role, word: p.word });
    }
    this.players.delete(playerId);
    this.votes.delete(playerId);
    for (const [voterId, targetId] of this.votes.entries()) {
      if (targetId === playerId) this.votes.delete(voterId);
    }
    if (this.hostId === playerId) {
      const next = [...this.players.values()].find((x) => x.connected) || [...this.players.values()][0];
      this.hostId = next ? next.id : null;
    }
    if (this.speakingOrder.includes(playerId)) {
      this.speakingOrder = this.speakingOrder.filter((x) => x !== playerId);
    }
    if (this.runoffCandidates) this.runoffCandidates.delete(playerId);
    this.touch();
    return p;
  }

  isHost(playerId) {
    return this.hostId === playerId;
  }

  isInGame() {
    return this.phase !== PHASES.LOBBY && this.phase !== PHASES.ENDED;
  }

  // Hand the host role to a connected player (used when the host stays disconnected).
  transferHostFrom(playerId) {
    if (this.hostId !== playerId) return false;
    const next = [...this.players.values()].find((x) => x.connected && x.id !== playerId);
    if (!next) return false;
    this.hostId = next.id;
    this.touch();
    return true;
  }

  // Drop players that are still disconnected (ghosts left over from a finished game).
  removeDisconnected() {
    for (const p of [...this.players.values()]) {
      if (!p.connected) this.removePlayer(p.id);
    }
  }

  effectiveUndercoverCount() {
    return this.config.undercoverCount ?? suggestedUndercoverCount(this.players.size);
  }

  // Called after a player was removed mid-game: the game may now be decided,
  // or the running vote may be complete / no longer make sense.
  afterRemoval() {
    if (!this.isInGame()) return null;
    const winner = this._checkWin();
    if (winner) return this._endGame(winner, null);
    if (this.phase !== PHASES.VOTE) return null;
    if (this.runoffCandidates && (this.runoffCandidates.size < 2 || this._eligibleVoters().length === 0)) {
      // the runoff no longer works — fall back to an open revote
      this.runoffCandidates = null;
      this.votes = new Map();
      return null;
    }
    const eligible = this._eligibleVoters();
    if (this.votes.size > 0 && eligible.every((id) => this.votes.has(id))) {
      return this.tallyVotes();
    }
    return null;
  }

  _checkWin() {
    const aliveList = [...this.players.values()].filter((p) => p.alive);
    const aliveCivilians = aliveList.filter((p) => p.role === 'civilian').length;
    const aliveUndercovers = aliveList.filter((p) => p.role === 'undercover').length;
    if (aliveUndercovers === 0) return 'civilians';
    if (aliveUndercovers >= aliveCivilians) return 'undercovers';
    return null;
  }

  // ---------- game flow ----------
  configure({ themeId, undercoverCount }) {
    if (themeId) this.config.themeId = themeId;
    if (typeof undercoverCount === 'number' && Number.isFinite(undercoverCount)) {
      this.config.undercoverCount = Math.max(1, Math.min(3, Math.floor(undercoverCount)));
    }
    this.touch();
  }

  canStart() {
    if (this.phase !== PHASES.LOBBY && this.phase !== PHASES.ENDED) {
      return { ok: false, reason: 'Game already in progress' };
    }
    if (this.players.size < 3) return { ok: false, reason: 'Need at least 3 players' };
    if (!this.config.themeId) return { ok: false, reason: 'Pick a theme first' };
    if (!themes.getById(this.config.themeId)) return { ok: false, reason: 'Unknown theme' };
    // undercovers must start as a strict minority, otherwise they have already won
    if (this.effectiveUndercoverCount() * 2 >= this.players.size) {
      return { ok: false, reason: 'Too many undercovers for player count' };
    }
    return { ok: true };
  }

  startGame() {
    const check = this.canStart();
    if (!check.ok) return check;

    this.round = 0;
    this.departed = [];
    this.winner = null;
    this.reveal = null;
    this.lastElimination = null;
    for (const p of this.players.values()) {
      p.alive = true;
      p.role = null;
      p.word = null;
    }
    this._startRound();
    return { ok: true };
  }

  _startRound() {
    this.round += 1;
    this.votes = new Map();
    this.voteRound = 'main';
    this.runoffCandidates = null;
    this.tieCount = 0;
    this.lastElimination = null;

    const themeId = this.config.themeId;
    const theme = themes.getById(themeId);
    let used = this.usedPairsByTheme.get(themeId);
    if (!used || (theme && used.size >= theme.pairs.length)) {
      used = new Set(); // first game on this theme, or every pair has been played
      this.usedPairsByTheme.set(themeId, used);
    }
    const pair = themes.pickPair(themeId, used);
    if (!pair) return { ok: false, reason: 'Theme has no pairs' };
    used.add(pair.index);
    this.currentPair = pair;

    const alivePlayers = [...this.players.values()].filter((p) => p.alive);
    const shuffled = shuffle(alivePlayers);
    const undercoverCount = Math.min(this.effectiveUndercoverCount(), alivePlayers.length - 1);
    for (let i = 0; i < shuffled.length; i++) {
      const isUndercover = i < undercoverCount;
      shuffled[i].role = isUndercover ? 'undercover' : 'civilian';
      shuffled[i].word = isUndercover ? pair.undercover : pair.civilian;
    }
    this.speakingOrder = shuffle(alivePlayers.map((p) => p.id));
    this.phase = PHASES.REVEAL;
    this.touch();
    return { ok: true };
  }

  moveToDescribe() {
    if (this.phase !== PHASES.REVEAL) return { ok: false, reason: 'Not in reveal phase' };
    this.phase = PHASES.DESCRIBE;
    this.touch();
    return { ok: true };
  }

  startVoting() {
    if (this.phase !== PHASES.DESCRIBE && this.phase !== PHASES.REVEAL) {
      return { ok: false, reason: 'Cannot start voting now' };
    }
    this.phase = PHASES.VOTE;
    this.votes = new Map();
    this.voteRound = 'main';
    this.runoffCandidates = null;
    this.tieCount = 0;
    this.lastElimination = null;
    this.touch();
    return { ok: true };
  }

  castVote(voterId, targetId) {
    if (this.phase !== PHASES.VOTE) return { ok: false, reason: 'Not voting phase' };
    const voter = this.players.get(voterId);
    const target = this.players.get(targetId);
    if (!voter || !voter.alive) return { ok: false, reason: 'You cannot vote' };
    if (!target || !target.alive) return { ok: false, reason: 'Invalid target' };
    if (voterId === targetId) return { ok: false, reason: 'Cannot vote yourself' };
    if (this.runoffCandidates && this.runoffCandidates.has(voterId)) {
      return { ok: false, reason: 'Tied players do not vote in the runoff' };
    }
    if (this.votes.has(voterId)) return { ok: false, reason: 'Your vote is locked' };
    if (this.runoffCandidates && !this.runoffCandidates.has(targetId)) {
      return { ok: false, reason: 'Target not in runoff' };
    }
    this.votes.set(voterId, targetId);
    this.touch();
    const eligibleVoters = this._eligibleVoters();
    const allVoted = eligibleVoters.every((id) => this.votes.has(id));
    if (allVoted) return { ok: true, tally: true };
    return { ok: true, tally: false };
  }

  _eligibleVoters() {
    if (this.runoffCandidates) {
      return [...this.players.values()]
        .filter((p) => p.alive && !this.runoffCandidates.has(p.id))
        .map((p) => p.id);
    }
    return [...this.players.values()].filter((p) => p.alive).map((p) => p.id);
  }

  tallyVotes() {
    if (this.phase !== PHASES.VOTE) return { ok: false, reason: 'Not voting phase' };
    const counts = new Map();
    for (const target of this.votes.values()) {
      counts.set(target, (counts.get(target) || 0) + 1);
    }
    if (counts.size === 0) {
      // no votes → skip elimination
      this.lastElimination = null;
      return this._afterElimination(null);
    }
    let max = 0;
    for (const c of counts.values()) if (c > max) max = c;
    const top = [...counts.entries()].filter(([, c]) => c === max).map(([id]) => id);

    if (top.length > 1) {
      this.tieCount += 1;
      if (this.tieCount >= 2) {
        // second tie: skip elimination, move on
        this.lastElimination = null;
        return this._afterElimination(null);
      }
      this.voteRound = 'runoff';
      const aliveCount = [...this.players.values()].filter((p) => p.alive).length;
      // If every alive player is tied nobody would be left to vote in a runoff,
      // so everyone simply votes again.
      this.runoffCandidates = top.length >= aliveCount ? null : new Set(top);
      this.votes = new Map();
      this.touch();
      return { ok: true, tally: 'runoff', tied: top };
    }

    const eliminatedId = top[0];
    const p = this.players.get(eliminatedId);
    p.alive = false;
    this.lastElimination = { playerId: eliminatedId, role: p.role, nickname: p.nickname };
    return this._afterElimination(this.lastElimination);
  }

  _afterElimination(elim) {
    const winner = this._checkWin();
    if (winner) return this._endGame(winner, elim);
    this.phase = PHASES.RESOLUTION;
    this.touch();
    return { ok: true, tally: 'eliminated', elimination: elim };
  }

  _endGame(winner, elim) {
    this.phase = PHASES.ENDED;
    this.winner = winner;
    this.reveal = [...this.players.values()]
      .map((p) => ({ playerId: p.id, nickname: p.nickname, role: p.role, word: p.word }))
      .concat(this.departed);
    this.touch();
    return { ok: true, tally: 'ended', elimination: elim, winner };
  }

  nextRound() {
    if (this.phase !== PHASES.RESOLUTION) return { ok: false, reason: 'Not in resolution' };
    // Words and roles stay the same for the whole game; only the round number,
    // speaking order and votes change. lastElimination is kept so the banner
    // stays visible while describing; it is cleared when the next vote starts.
    this.round += 1;
    this.phase = PHASES.DESCRIBE;
    this.votes = new Map();
    this.voteRound = 'main';
    this.runoffCandidates = null;
    this.tieCount = 0;
    // update speaking order to alive players only
    this.speakingOrder = shuffle([...this.players.values()].filter((p) => p.alive).map((p) => p.id));
    this.touch();
    return { ok: true };
  }

  playAgain() {
    if (this.phase !== PHASES.ENDED) return { ok: false, reason: 'Game is not over' };
    this.removeDisconnected();
    this.departed = [];
    this.phase = PHASES.LOBBY;
    this.round = 0;
    this.currentPair = null;
    this.speakingOrder = [];
    this.votes = new Map();
    this.voteRound = 'main';
    this.runoffCandidates = null;
    this.tieCount = 0;
    this.lastElimination = null;
    this.winner = null;
    this.reveal = null;
    for (const p of this.players.values()) {
      p.alive = true;
      p.role = null;
      p.word = null;
    }
    this.touch();
    return { ok: true };
  }

  // ---------- serialization ----------
  publicState() {
    return {
      code: this.code,
      phase: this.phase,
      hostId: this.hostId,
      round: this.round,
      config: {
        themeId: this.config.themeId,
        themeName: this.config.themeId ? (themes.getById(this.config.themeId)?.name || null) : null,
        undercoverCount: this.effectiveUndercoverCount(),
        undercoverAuto: this.config.undercoverCount == null,
      },
      players: [...this.players.values()].map((p) => ({
        id: p.id,
        nickname: p.nickname,
        connected: p.connected,
        alive: p.alive,
        isHost: p.id === this.hostId,
      })),
      speakingOrder: this.speakingOrder.slice(),
      voteRound: this.voteRound,
      runoffCandidates: this.runoffCandidates ? [...this.runoffCandidates] : null,
      votesReceived: this._voteProgress(),
      lastElimination: this.lastElimination,
      winner: this.winner,
      reveal: this.reveal,
    };
  }

  _voteProgress() {
    // only show how many have voted, not who voted for whom
    if (this.phase !== PHASES.VOTE) return { count: 0, needed: 0, voterIds: [] };
    const eligible = this._eligibleVoters();
    return {
      count: [...this.votes.keys()].filter((id) => this.players.get(id)?.alive).length,
      needed: eligible.length,
      voterIds: [...this.votes.keys()],
    };
  }
}

module.exports = { Room, PHASES, cleanNickname };
