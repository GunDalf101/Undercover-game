const { createRoom, getRoom, deleteRoom } = require('./rooms');
const { cleanNickname } = require('./room');
const themes = require('./themes');

// How long a disconnected player keeps their seat (lobby/results) or the host
// role (mid-game) before the server gives up on them.
const DISCONNECT_GRACE_MS = Number(process.env.DISCONNECT_GRACE_MS) || 30 * 1000;

function roomChannel(code) {
  return `room:${code}`;
}

function emitRoomState(io, room) {
  io.to(roomChannel(room.code)).emit('room:state', room.publicState());
}

function sendPrivateWord(io, room, player) {
  if (!player.socketId) return;
  io.to(player.socketId).emit('you:word', {
    word: player.word,
    role: null, // role hidden until game ends
    round: room.round,
    themes: room.config.themeIds,
  });
}

function broadcastReveal(io, room) {
  for (const p of room.players.values()) {
    if (p.word && p.alive) sendPrivateWord(io, room, p);
  }
}

function socketError(socket, code, message) {
  socket.emit('error:msg', { code, message });
}

// Broadcast the new state plus the one-off event matching a tally outcome.
function emitOutcome(io, room, outcome) {
  emitRoomState(io, room);
  if (!outcome) return;
  const channel = io.to(roomChannel(room.code));
  if (outcome.tally === 'eliminated') {
    channel.emit('round:eliminated', outcome.elimination);
  } else if (outcome.tally === 'runoff') {
    channel.emit('vote:runoff', { candidates: outcome.tied });
  } else if (outcome.tally === 'ended') {
    channel.emit('game:ended', { winner: outcome.winner, reveal: room.reveal });
  }
}

function clearGraceTimer(player) {
  if (player && player.graceTimer) {
    clearTimeout(player.graceTimer);
    player.graceTimer = null;
  }
}

// Remove a player for good and let the game react (win check, vote completion).
function dropPlayer(io, room, playerId) {
  const player = room.players.get(playerId);
  if (!player) return;
  clearGraceTimer(player);
  room.removePlayer(playerId);
  if (room.players.size === 0) {
    deleteRoom(room.code);
    return;
  }
  emitOutcome(io, room, room.afterRemoval());
}

function attach(io) {
  io.on('connection', (socket) => {
    socket.data.bound = null; // { roomCode, playerId }

    // Registers a handler that tolerates missing/malformed payloads and never
    // lets an exception escape (an uncaught throw would take the process down).
    function on(event, handler) {
      socket.on(event, (...args) => {
        const last = args[args.length - 1];
        const cb = typeof last === 'function' ? last : () => {};
        const first = args[0];
        const payload = first && typeof first === 'object' ? first : {};
        try {
          handler(payload, cb);
        } catch (err) {
          console.error(`[socket] ${event} failed:`, err);
          cb({ ok: false, error: 'Server error', reason: 'Server error' });
        }
      });
    }

    function boundRoom() {
      const bound = socket.data.bound;
      if (!bound) return null;
      const room = getRoom(bound.roomCode);
      if (!room || !room.players.has(bound.playerId)) return null;
      return { room, playerId: bound.playerId };
    }

    // Like `on`, but only runs for the host of the socket's room.
    function onHost(event, handler) {
      on(event, (payload, cb) => {
        const ctx = boundRoom();
        if (!ctx) {
          cb({ ok: false, reason: 'Not in a room' });
          return;
        }
        if (!ctx.room.isHost(ctx.playerId)) {
          cb({ ok: false, reason: 'Only the host can do that' });
          socketError(socket, 'not_host', 'Only the host can do that');
          return;
        }
        handler(ctx.room, payload, cb);
      });
    }

    // A socket can only sit in one seat: leave the current one before taking another.
    function leaveCurrent() {
      const bound = socket.data.bound;
      if (!bound) return;
      socket.data.bound = null;
      socket.leave(roomChannel(bound.roomCode));
      const room = getRoom(bound.roomCode);
      if (room) dropPlayer(io, room, bound.playerId);
    }

    function joinedPayload(room, player) {
      return {
        ok: true,
        roomCode: room.code,
        playerId: player.id,
        token: player.token,
        state: room.publicState(),
        themes: themes.list(),
      };
    }

    on('theme:list', (_payload, cb) => {
      cb(themes.list());
    });

    on('room:create', ({ nickname }, cb) => {
      leaveCurrent();
      const room = createRoom();
      const player = room.addPlayer(nickname, socket.id);
      socket.join(roomChannel(room.code));
      socket.data.bound = { roomCode: room.code, playerId: player.id };
      cb(joinedPayload(room, player));
      emitRoomState(io, room);
    });

    on('room:join', ({ roomCode, nickname, playerId, token }, cb) => {
      const room = getRoom(typeof roomCode === 'string' ? roomCode : '');
      if (!room) {
        cb({ ok: false, error: 'Room not found' });
        return;
      }

      // Already seated in this room on this socket: just hand the seat back.
      const bound = socket.data.bound;
      if (bound && bound.roomCode === room.code && room.players.has(bound.playerId)) {
        cb(joinedPayload(room, room.players.get(bound.playerId)));
        return;
      }

      let player = null;
      if (typeof playerId === 'string' && typeof token === 'string') {
        const previousSocketId = room.players.get(playerId)?.socketId;
        player = room.rebind(playerId, token, socket.id);
        if (player) {
          clearGraceTimer(player);
          // detach a stale socket (e.g. a duplicated tab) from this seat
          if (previousSocketId && previousSocketId !== socket.id) {
            const old = io.sockets.sockets.get(previousSocketId);
            if (old) {
              old.data.bound = null;
              old.leave(roomChannel(room.code));
            }
          }
          if (typeof nickname === 'string' && nickname.trim()) {
            player.nickname = cleanNickname(nickname);
          }
          // if the host has been gone past the grace period, the returning player takes over
          const host = room.players.get(room.hostId);
          if (host && !host.connected && !host.graceTimer) room.transferHostFrom(host.id);
        }
      }
      if (!player) {
        if (room.isInGame()) {
          cb({ ok: false, error: 'Game already in progress' });
          return;
        }
        if (room.players.size >= 20) {
          cb({ ok: false, error: 'Room is full' });
          return;
        }
      }
      leaveCurrent(); // drop a seat in another room, if any
      if (!player) player = room.addPlayer(nickname, socket.id);

      socket.join(roomChannel(room.code));
      socket.data.bound = { roomCode: room.code, playerId: player.id };
      cb(joinedPayload(room, player));
      // if game is mid-round, resend their private word
      if (player.word && player.alive && room.isInGame()) {
        sendPrivateWord(io, room, player);
      }
      emitRoomState(io, room);
    });

    on('room:leave', (_payload, cb) => {
      leaveCurrent();
      cb({ ok: true });
    });

    onHost('host:configure', (room, { themeIds, themeId, undercoverCount }, cb) => {
      // `themeId` (single) is still accepted from older clients
      const requested = Array.isArray(themeIds) ? themeIds : typeof themeId === 'string' ? [themeId] : null;
      if (requested && requested.some((id) => !themes.getById(id))) {
        cb({ ok: false, reason: 'Unknown theme' });
        socketError(socket, 'bad_theme', 'Unknown theme');
        return;
      }
      room.configure({ themeIds: requested, undercoverCount });
      cb({ ok: true });
      emitRoomState(io, room);
    });

    onHost('host:startGame', (room, _payload, cb) => {
      const res = room.startGame();
      if (!res.ok) {
        cb(res);
        socketError(socket, 'cannot_start', res.reason);
        return;
      }
      broadcastReveal(io, room);
      emitRoomState(io, room);
      cb({ ok: true });
    });

    // Simple host-driven phase changes share one shape.
    function hostAction(event, run) {
      onHost(event, (room, _payload, cb) => {
        const res = run(room);
        cb(res);
        if (!res.ok) {
          socketError(socket, 'bad_phase', res.reason);
          return;
        }
        emitRoomState(io, room);
      });
    }
    hostAction('host:startDescribing', (room) => room.moveToDescribe());
    hostAction('host:startVoting', (room) => room.startVoting());
    hostAction('host:nextRound', (room) => room.nextRound());
    hostAction('host:playAgain', (room) => room.playAgain());

    on('vote:cast', ({ targetPlayerId }, cb) => {
      const ctx = boundRoom();
      if (!ctx) {
        cb({ ok: false, reason: 'Not in a room' });
        return;
      }
      const { room } = ctx;
      const res = room.castVote(ctx.playerId, targetPlayerId);
      cb(res);
      if (!res.ok) {
        socketError(socket, 'bad_vote', res.reason);
        return;
      }
      emitOutcome(io, room, res.tally ? room.tallyVotes() : null);
    });

    onHost('host:forceTally', (room, _payload, cb) => {
      const outcome = room.tallyVotes();
      cb(outcome);
      if (!outcome.ok) {
        socketError(socket, 'bad_phase', outcome.reason);
        return;
      }
      emitOutcome(io, room, outcome);
    });

    onHost('host:kick', (room, { playerId }, cb) => {
      const target = room.players.get(playerId);
      if (!target || playerId === socket.data.bound.playerId) {
        cb({ ok: false, reason: 'Cannot kick that player' });
        return;
      }
      const targetSocket = target.socketId ? io.sockets.sockets.get(target.socketId) : null;
      if (targetSocket) {
        targetSocket.emit('room:kicked');
        targetSocket.leave(roomChannel(room.code));
        targetSocket.data.bound = null;
      }
      dropPlayer(io, room, playerId);
      cb({ ok: true });
    });

    socket.on('disconnect', () => {
      const ctx = boundRoom();
      if (!ctx) return;
      const { room, playerId } = ctx;
      const player = room.markDisconnected(socket.id);
      if (!player) return;
      emitRoomState(io, room);

      // Give the player time to come back (refresh, phone lock, network blip).
      clearGraceTimer(player);
      player.graceTimer = setTimeout(() => {
        player.graceTimer = null;
        if (getRoom(room.code) !== room) return;
        if (room.players.get(playerId) !== player || player.connected) return;
        if (room.isInGame()) {
          // keep their seat so they can rejoin, but don't leave the room without a host
          if (room.transferHostFrom(playerId)) emitRoomState(io, room);
        } else {
          dropPlayer(io, room, playerId);
        }
      }, DISCONNECT_GRACE_MS);
      player.graceTimer.unref();
    });
  });
}

module.exports = { attach };
