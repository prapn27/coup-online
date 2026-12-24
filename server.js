const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' }
});

const PORT = process.env.PORT || 3000;
app.use(express.static(path.join(__dirname, 'public')));

// =========================================================
// CONSTANTS & ROLE DEFINITIONS
// =========================================================
const ROLE_NAMES_TH = {
  duke: 'ดยุค',
  assassin: 'นักฆ่า',
  captain: 'กัปตัน',
  ambassador: 'ทูต',
  contessa: 'เคาน์เตส'
};

const ACTIONS = {
  income:      { id: 'income',      th: 'รับรายได้',       role: null,         cost: 0, target: false, blockRoles: [] },
  foreign_aid: { id: 'foreign_aid', th: 'ขอความช่วยเหลือ', role: null,         cost: 0, target: false, blockRoles: ['duke'], blockAny: true },
  coup:        { id: 'coup',        th: 'รัฐประหาร',       role: null,         cost: 7, target: true,  blockRoles: [] },
  tax:         { id: 'tax',         th: 'เก็บภาษี',        role: 'duke',       cost: 0, target: false, blockRoles: [] },
  assassinate: { id: 'assassinate', th: 'ลอบสังหาร',       role: 'assassin',   cost: 3, target: true,  blockRoles: ['contessa'], blockAny: false },
  steal:       { id: 'steal',       th: 'ปล้นเหรียญ',      role: 'captain',    cost: 0, target: true,  blockRoles: ['captain', 'ambassador'], blockAny: false },
  exchange:    { id: 'exchange',    th: 'เปลี่ยนการ์ด',     role: 'ambassador', cost: 0, target: false, blockRoles: [] }
};

const BOT_NAMES = ['ลอร์ดวิคเตอร์ (AI)', 'เลดี้เซเลน่า (AI)', 'นายพลคอร์วุส (AI)', 'เคานต์มาร์คัส (AI)', 'ดัชเชสไอรีน (AI)'];
const REACTION_TIMEOUT_MS = 20000;

const rooms = new Map();

// =========================================================
// HELPERS
// =========================================================
function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  do {
    code = '';
    for (let i = 0; i < 4; i++) {
      code += chars[Math.floor(Math.random() * chars.length)];
    }
  } while (rooms.has(code));
  return code;
}

function createDeck() {
  const roles = ['duke', 'assassin', 'captain', 'ambassador', 'contessa'];
  const d = [];
  roles.forEach(r => d.push(r, r, r));
  return shuffle(d);
}

function drawCard(room) {
  if (room.deck.length === 0) return 'duke';
  return room.deck.pop();
}

function returnCardToDeck(room, role) {
  room.deck.push(role);
  shuffle(room.deck);
}

function alivePlayers(room) {
  return room.players.filter(p => p.alive);
}

function liveCards(player) {
  return player.cards.filter(c => !c.revealed);
}

function playerHasRole(player, role) {
  return player.cards.some(c => !c.revealed && c.role === role);
}

function countRevealedRole(room, role) {
  let n = 0;
  room.players.forEach(p => {
    p.cards.forEach(c => {
      if (c.revealed && c.role === role) n++;
    });
  });
  return n;
}

function clearRoomTimers(room) {
  if (room.reactionTimer) {
    clearTimeout(room.reactionTimer);
    room.reactionTimer = null;
  }
  room.timers.forEach(t => clearTimeout(t));
  room.timers = [];
  room.deadline = null;
}

function scheduleRoom(room, fn, ms) {
  const id = setTimeout(() => {
    room.timers = room.timers.filter(x => x !== id);
    if (!rooms.has(room.code)) return;
    fn();
  }, ms);
  room.timers.push(id);
  return id;
}

function addLog(room, text, tone = 'normal') {
  room.logs.unshift({ text, tone, turn: room.turnNumber });
  if (room.logs.length > 50) room.logs.pop();
}

function sanitizeRoomForPlayer(room, viewerId) {
  return {
    code: room.code,
    hostId: room.hostId,
    phase: room.phase,
    turnNumber: room.turnNumber,
    currentPlayerId: room.players[room.currentIdx] ? room.players[room.currentIdx].id : null,
    deckCount: room.deck.length,
    deadline: room.deadline,
    stage: room.stage,
    pending: room.pending ? {
      actionId: room.pending.actionId,
      actorId: room.pending.actorId,
      targetId: room.pending.targetId,
      claimedRole: room.pending.claimedRole,
      blockId: room.pending.blockId,
      blockRole: room.pending.blockRole,
      eligibleIds: room.pending.eligibleIds || [],
      passedIds: Array.from(room.pending.passedIds || [])
    } : null,
    loseInfluence: room.loseInfluence ? {
      playerId: room.loseInfluence.playerId,
      reason: room.loseInfluence.reason
    } : null,
    exchange: (room.exchange && room.exchange.playerId === viewerId) ? {
      playerId: room.exchange.playerId,
      pool: room.exchange.pool,
      keepCount: room.exchange.keepCount
    } : null,
    winnerId: room.winnerId,
    logs: room.logs.slice(0, 30),
    chat: room.chat.slice(-40),
    players: room.players.map(p => ({
      id: p.id,
      name: p.name,
      isBot: p.isBot,
      connected: p.connected,
      coins: p.coins,
      alive: p.alive,
      wins: p.wins || 0,
      eliminations: p.eliminations || 0,
      challengesWon: p.challengesWon || 0,
      cards: p.cards.map(c => ({
        revealed: c.revealed,
        role: (c.revealed || p.id === viewerId || room.phase === 'GAME_OVER') ? c.role : null
      }))
    }))
  };
}

function broadcastRoom(room) {
  room.players.forEach(p => {
    if (!p.isBot && p.socketId) {
      io.to(p.socketId).emit('room_state', sanitizeRoomForPlayer(room, p.id));
    }
  });
}

function emitSfx(room, sfx) {
  io.to(room.code).emit('sfx', sfx);
}

function emitFinisher(room, payload) {
  io.to(room.code).emit('finisher', payload);
}

// =========================================================
// CORE GAME FLOW
// =========================================================
function startGame(room) {
  if (room.players.length < 2) return;
  clearRoomTimers(room);

  room.deck = createDeck();
  room.turnNumber = 1;
  room.winnerId = null;
  room.pending = null;
  room.loseInfluence = null;
  room.exchange = null;
  room.logs = [];

  room.players.forEach(p => {
    p.coins = 2;
    p.alive = true;
    p.cards = [
      { role: drawCard(room), revealed: false },
      { role: drawCard(room), revealed: false }
    ];
  });

  room.currentIdx = Math.floor(Math.random() * room.players.length);
  addLog(room, `เริ่มเกมรัฐประหาร (${room.players.length} ผู้เล่น) ทุกคนได้รับ 2 เหรียญและการ์ด 2 ใบ`, 'gold');
  emitSfx(room, 'card');
  beginTurn(room);
}

function checkWinCondition(room) {
  const alive = alivePlayers(room);
  if (alive.length <= 1) {
    clearRoomTimers(room);
    room.phase = 'GAME_OVER';
    room.winnerId = alive[0] ? alive[0].id : null;
    room.pending = null;
    room.loseInfluence = null;
    room.exchange = null;
    if (alive[0]) {
      alive[0].wins = (alive[0].wins || 0) + 1;
    }
    const winnerName = alive[0] ? alive[0].name : 'ไม่มีผู้ชนะ';
    room.stage = {
      badge: 'จบเกม',
      title: `${winnerName} ชนะการรัฐประหาร!`,
      subtitle: 'โฮสต์สามารถกด "เล่นรอบใหม่" เพื่อเริ่มเกมถัดไปได้ทันที'
    };
    addLog(room, `🏆 ${winnerName} เป็นผู้รอดชีวิตคนสุดท้ายและชนะเกม!`, 'gold');
    emitSfx(room, 'win');
    broadcastRoom(room);
    return true;
  }
  return false;
}

function nextTurn(room) {
  if (checkWinCondition(room)) return;
  clearRoomTimers(room);
  room.pending = null;
  room.loseInfluence = null;
  room.exchange = null;

  let next = (room.currentIdx + 1) % room.players.length;
  while (!room.players[next].alive) {
    next = (room.currentIdx + 1) % room.players.length;
    break;
  }
  // Safe loop for next alive
  for (let step = 1; step <= room.players.length; step++) {
    const idx = (room.currentIdx + step) % room.players.length;
    if (room.players[idx].alive) {
      next = idx;
      break;
    }
  }
  room.currentIdx = next;
  room.turnNumber++;
  beginTurn(room);
}

function beginTurn(room) {
  if (checkWinCondition(room)) return;
  const actor = room.players[room.currentIdx];
  room.phase = 'TURN_SELECT';
  room.stage = {
    badge: `ตาของ ${actor.name}`,
    title: actor.coins >= 10
      ? `${actor.name} มี ${actor.coins} เหรียญ — ต้องทำรัฐประหาร!`
      : `รอ ${actor.name} เลือกแอ็กชัน`,
    subtitle: `เหรียญ: ${actor.coins} • การ์ดที่เหลือ: ${liveCards(actor).length} ใบ`
  };
  broadcastRoom(room);

  if (actor.isBot || !actor.connected) {
    scheduleRoom(room, () => aiTakeTurn(room, actor), 1000);
  }
}

function declareAction(room, actorId, actionId, targetId = null) {
  if (room.phase !== 'TURN_SELECT') return;
  const actor = room.players[room.currentIdx];
  if (!actor || actor.id !== actorId || !actor.alive) return;

  const act = ACTIONS[actionId];
  if (!act) return;
  if (actor.coins >= 10 && actionId !== 'coup') return;
  if (actor.coins < act.cost) return;

  let target = null;
  if (act.target) {
    target = room.players.find(p => p.id === targetId && p.alive && p.id !== actor.id);
    if (!target) return;
    if (actionId === 'steal' && target.coins <= 0) return;
  }

  if (act.cost > 0) actor.coins -= act.cost;

  room.pending = {
    actionId,
    actorId: actor.id,
    targetId: target ? target.id : null,
    claimedRole: act.role,
    blockId: null,
    blockRole: null,
    eligibleIds: [],
    passedIds: new Set()
  };

  const roleText = act.role ? ` (อ้าง ${ROLE_NAMES_TH[act.role]})` : '';
  const targetText = target ? ` ใส่ ${target.name}` : '';
  addLog(room, `${actor.name} ใช้ "${act.th}"${roleText}${targetText}`, actionId === 'coup' ? 'danger' : 'action');

  if (actionId === 'income' || actionId === 'coup') {
    emitSfx(room, 'card');
    broadcastRoom(room);
    scheduleRoom(room, () => resolveAction(room), 650);
    return;
  }

  if (act.role) {
    openActionChallengeWindow(room);
  } else {
    openBlockWindow(room);
  }
}

function startReactionTimer(room, onTimeout) {
  clearRoomTimers(room);
  room.deadline = Date.now() + REACTION_TIMEOUT_MS;
  room.reactionTimer = setTimeout(() => {
    room.reactionTimer = null;
    room.deadline = null;
    if (!rooms.has(room.code)) return;
    onTimeout();
  }, REACTION_TIMEOUT_MS);
}

function openActionChallengeWindow(room) {
  const p = room.pending;
  const actor = room.players.find(x => x.id === p.actorId);
  const target = p.targetId ? room.players.find(x => x.id === p.targetId) : null;
  const act = ACTIONS[p.actionId];

  const eligible = room.players.filter(pl => pl.alive && pl.id !== p.actorId);
  p.eligibleIds = eligible.map(pl => pl.id);
  p.passedIds = new Set();

  // Auto-pass disconnected players
  eligible.forEach(pl => {
    if (!pl.isBot && !pl.connected) p.passedIds.add(pl.id);
  });

  room.phase = 'ACTION_CHALLENGE';
  room.stage = {
    badge: 'โอกาสจับโกหก',
    title: `${actor.name} อ้าง "${ROLE_NAMES_TH[p.claimedRole]}" เพื่อ${act.th}${target ? ' ใส่ ' + target.name : ''}`,
    subtitle: 'ผู้เล่นคนอื่นสามารถกด "จับโกหก" หรือ "ปล่อยผ่าน" ได้ภายใน 20 วินาที'
  };

  startReactionTimer(room, () => finishActionChallengeNoChallenger(room));
  broadcastRoom(room);

  // Schedule AI decisions
  eligible.filter(pl => pl.isBot).forEach((bot, idx) => {
    scheduleRoom(room, () => {
      if (room.phase !== 'ACTION_CHALLENGE') return;
      if (aiShouldChallenge(room, bot, p.claimedRole, p.targetId, 'action')) {
        handleChallenge(room, bot.id, 'action');
      } else {
        handlePass(room, bot.id);
      }
    }, 900 + idx * 450);
  });

  checkAllPassed(room);
}

function finishActionChallengeNoChallenger(room) {
  if (room.phase !== 'ACTION_CHALLENGE' || !room.pending) return;
  clearRoomTimers(room);
  const act = ACTIONS[room.pending.actionId];
  if (act.blockRoles.length > 0) {
    openBlockWindow(room);
  } else {
    resolveAction(room);
  }
}

function openBlockWindow(room) {
  const p = room.pending;
  const actor = room.players.find(x => x.id === p.actorId);
  const target = p.targetId ? room.players.find(x => x.id === p.targetId) : null;
  const act = ACTIONS[p.actionId];

  const eligible = act.blockAny
    ? room.players.filter(pl => pl.alive && pl.id !== p.actorId)
    : (target && target.alive ? [target] : []);

  if (eligible.length === 0) {
    resolveAction(room);
    return;
  }

  p.eligibleIds = eligible.map(pl => pl.id);
  p.passedIds = new Set();
  eligible.forEach(pl => {
    if (!pl.isBot && !pl.connected) p.passedIds.add(pl.id);
  });

  room.phase = 'BLOCK_WINDOW';
  room.stage = {
    badge: 'โอกาสบล็อกแอ็กชัน',
    title: `${actor.name} กำลังจะ${act.th}${target ? ' ใส่ ' + target.name : ''}`,
    subtitle: act.blockAny
      ? 'ผู้เล่นคนใดก็ได้สามารถอ้าง "ดยุค" เพื่อบล็อก หรือกดปล่อยผ่าน'
      : `${target.name} สามารถเลือกบล็อกหรือยอมให้ทำได้`
  };

  startReactionTimer(room, () => {
    if (room.phase === 'BLOCK_WINDOW') resolveAction(room);
  });
  broadcastRoom(room);

  eligible.filter(pl => pl.isBot).forEach((bot, idx) => {
    scheduleRoom(room, () => {
      if (room.phase !== 'BLOCK_WINDOW') return;
      const role = aiChooseBlock(room, bot, act);
      if (role) {
        handleBlock(room, bot.id, role);
      } else {
        handlePass(room, bot.id);
      }
    }, 900 + idx * 450);
  });

  checkAllPassed(room);
}

function handleBlock(room, blockerId, roleId) {
  if (room.phase !== 'BLOCK_WINDOW' || !room.pending) return;
  const p = room.pending;
  const act = ACTIONS[p.actionId];
  if (!p.eligibleIds.includes(blockerId)) return;
  if (!act.blockRoles.includes(roleId)) return;

  clearRoomTimers(room);
  p.blockId = blockerId;
  p.blockRole = roleId;

  const blocker = room.players.find(x => x.id === blockerId);
  emitSfx(room, 'block');
  addLog(room, `${blocker.name} อ้าง "${ROLE_NAMES_TH[roleId]}" เพื่อบล็อก!`, 'block');

  openBlockChallengeWindow(room);
}

function openBlockChallengeWindow(room) {
  const p = room.pending;
  const blocker = room.players.find(x => x.id === p.blockId);
  const eligible = room.players.filter(pl => pl.alive && pl.id !== p.blockId);

  p.eligibleIds = eligible.map(pl => pl.id);
  p.passedIds = new Set();
  eligible.forEach(pl => {
    if (!pl.isBot && !pl.connected) p.passedIds.add(pl.id);
  });

  room.phase = 'BLOCK_CHALLENGE';
  room.stage = {
    badge: 'จับโกหกการบล็อก?',
    title: `${blocker.name} อ้าง "${ROLE_NAMES_TH[p.blockRole]}" เพื่อบล็อก!`,
    subtitle: 'ผู้เล่นคนอื่นสามารถจับโกหกการบล็อก หรือยอมรับการบล็อกได้'
  };

  startReactionTimer(room, () => finishBlockAccepted(room));
  broadcastRoom(room);

  eligible.filter(pl => pl.isBot).forEach((bot, idx) => {
    scheduleRoom(room, () => {
      if (room.phase !== 'BLOCK_CHALLENGE') return;
      if (aiShouldChallenge(room, bot, p.blockRole, p.actorId, 'block')) {
        handleChallenge(room, bot.id, 'block');
      } else {
        handlePass(room, bot.id);
      }
    }, 900 + idx * 450);
  });

  checkAllPassed(room);
}

function finishBlockAccepted(room) {
  if (room.phase !== 'BLOCK_CHALLENGE' || !room.pending) return;
  clearRoomTimers(room);
  const blocker = room.players.find(x => x.id === room.pending.blockId);
  addLog(room, `การบล็อกของ ${blocker.name} สำเร็จ! แอ็กชันถูกยกเลิก`, 'block');
  room.stage = {
    badge: 'บล็อกสำเร็จ',
    title: `แอ็กชันถูกบล็อกโดย ${blocker.name}`,
    subtitle: 'กำลังเข้าสู่เทิร์นถัดไป...'
  };
  broadcastRoom(room);
  scheduleRoom(room, () => nextTurn(room), 1100);
}

function handlePass(room, playerId) {
  if (!room.pending) return;
  if (!['ACTION_CHALLENGE', 'BLOCK_WINDOW', 'BLOCK_CHALLENGE'].includes(room.phase)) return;
  if (!room.pending.eligibleIds.includes(playerId)) return;

  room.pending.passedIds.add(playerId);
  if (!checkAllPassed(room)) {
    broadcastRoom(room);
  }
}

function checkAllPassed(room) {
  const p = room.pending;
  if (!p) return false;
  const allDone = p.eligibleIds.every(id => p.passedIds.has(id));
  if (!allDone) return false;

  if (room.phase === 'ACTION_CHALLENGE') {
    finishActionChallengeNoChallenger(room);
    return true;
  }
  if (room.phase === 'BLOCK_WINDOW') {
    clearRoomTimers(room);
    resolveAction(room);
    return true;
  }
  if (room.phase === 'BLOCK_CHALLENGE') {
    finishBlockAccepted(room);
    return true;
  }
  return false;
}

function handleChallenge(room, challengerId, kind) {
  if (!room.pending) return;
  if (kind === 'action' && room.phase !== 'ACTION_CHALLENGE') return;
  if (kind === 'block' && room.phase !== 'BLOCK_CHALLENGE') return;
  if (!room.pending.eligibleIds.includes(challengerId)) return;

  clearRoomTimers(room);
  const p = room.pending;
  const accusedId = kind === 'action' ? p.actorId : p.blockId;
  const claimedRole = kind === 'action' ? p.claimedRole : p.blockRole;

  const challenger = room.players.find(x => x.id === challengerId);
  const accused = room.players.find(x => x.id === accusedId);

  emitSfx(room, 'challenge');
  addLog(room, `${challenger.name} จับโกหก ${accused.name} (อ้าง ${ROLE_NAMES_TH[claimedRole]})!`, 'danger');

  const hasCard = playerHasRole(accused, claimedRole);
  if (hasCard) {
    // Truth! Swap accused card, challenger loses influence
    accused.challengesWon = (accused.challengesWon || 0) + 1;
    const cardObj = accused.cards.find(c => !c.revealed && c.role === claimedRole);
    if (cardObj) {
      returnCardToDeck(room, cardObj.role);
      cardObj.role = drawCard(room);
    }
    addLog(room, `${accused.name} โชว์ "${ROLE_NAMES_TH[claimedRole]}" ของจริง! ${challenger.name} ทายผิดและต้องเสียการ์ด 1 ใบ`, 'gold');
    room.stage = {
      badge: 'จับโกหกพลาด!',
      title: `${accused.name} มี "${ROLE_NAMES_TH[claimedRole]}" จริง!`,
      subtitle: `${challenger.name} ต้องเสียอิทธิพล 1 ใบ`
    };
    broadcastRoom(room);

    scheduleRoom(room, () => {
      triggerLoseInfluence(room, challenger.id, `จับโกหก ${accused.name} พลาด`, () => {
        if (checkWinCondition(room)) return;
        if (kind === 'action') {
          const target = p.targetId ? room.players.find(x => x.id === p.targetId) : null;
          if (ACTIONS[p.actionId].blockRoles.length > 0 && (!target || target.alive)) {
            openBlockWindow(room);
          } else {
            resolveAction(room);
          }
        } else {
          addLog(room, `การบล็อกของ ${accused.name} มีผล! แอ็กชันถูกยกเลิก`, 'block');
          scheduleRoom(room, () => nextTurn(room), 900);
        }
      }, { attackerName: accused.name, attackerId: accused.id, method: `จับโกหกพลาด (${ROLE_NAMES_TH[claimedRole]})`, effectType: claimedRole || 'challenge' });
    }, 1100);
  } else {
    // Bluff caught!
    challenger.challengesWon = (challenger.challengesWon || 0) + 1;
    if (kind === 'action' && p.actionId === 'assassinate') {
      accused.coins += 3;
    }
    addLog(room, `จับโป๊ะสำเร็จ! ${accused.name} ไม่มี "${ROLE_NAMES_TH[claimedRole]}" และต้องเสียการ์ด 1 ใบ`, 'danger');
    room.stage = {
      badge: 'จับโป๊ะสำเร็จ!',
      title: `${accused.name} โกหก! ไม่มี "${ROLE_NAMES_TH[claimedRole]}"`,
      subtitle: `${accused.name} ต้องเสียอิทธิพล 1 ใบ`
    };
    broadcastRoom(room);

    scheduleRoom(room, () => {
      triggerLoseInfluence(room, accused.id, `ถูก ${challenger.name} จับโป๊ะได้ว่าไม่มี ${ROLE_NAMES_TH[claimedRole]}`, () => {
        if (checkWinCondition(room)) return;
        if (kind === 'action') {
          scheduleRoom(room, () => nextTurn(room), 800);
        } else {
          addLog(room, `การบล็อกล้มเหลว! แอ็กชันของ ${room.players.find(x => x.id === p.actorId).name} ทำงานตามปกติ`, 'action');
          scheduleRoom(room, () => resolveAction(room), 800);
        }
      }, { attackerName: challenger.name, attackerId: challenger.id, method: `จับโป๊ะ ${ROLE_NAMES_TH[claimedRole]}!`, effectType: 'challenge' });
    }, 1100);
  }
}

function resolveAction(room) {
  const p = room.pending;
  if (!p) return;
  const actor = room.players.find(x => x.id === p.actorId);
  const target = p.targetId ? room.players.find(x => x.id === p.targetId) : null;
  room.phase = 'RESOLVE';

  if (p.actionId === 'income') {
    actor.coins += 1;
    emitSfx(room, 'coin');
    addLog(room, `${actor.name} รับรายได้ +1 เหรียญ (รวม ${actor.coins})`, 'gold');
    room.stage = { badge: 'สำเร็จ', title: `${actor.name} รับรายได้ +1 เหรียญ`, subtitle: 'กำลังเข้าสู่เทิร์นถัดไป...' };
    broadcastRoom(room);
    scheduleRoom(room, () => nextTurn(room), 950);
    return;
  }

  if (p.actionId === 'foreign_aid') {
    actor.coins += 2;
    emitSfx(room, 'coin');
    addLog(room, `${actor.name} รับความช่วยเหลือ +2 เหรียญ (รวม ${actor.coins})`, 'gold');
    room.stage = { badge: 'สำเร็จ', title: `${actor.name} รับความช่วยเหลือ +2 เหรียญ`, subtitle: 'กำลังเข้าสู่เทิร์นถัดไป...' };
    broadcastRoom(room);
    scheduleRoom(room, () => nextTurn(room), 950);
    return;
  }

  if (p.actionId === 'tax') {
    actor.coins += 3;
    emitSfx(room, 'coin');
    addLog(room, `${actor.name} เก็บภาษี +3 เหรียญ (รวม ${actor.coins})`, 'gold');
    room.stage = { badge: 'สำเร็จ', title: `${actor.name} เก็บภาษี +3 เหรียญ`, subtitle: 'กำลังเข้าสู่เทิร์นถัดไป...' };
    broadcastRoom(room);
    scheduleRoom(room, () => nextTurn(room), 950);
    return;
  }

  if (p.actionId === 'steal') {
    if (target && target.alive) {
      const stolen = Math.min(2, target.coins);
      target.coins -= stolen;
      actor.coins += stolen;
      emitSfx(room, 'coin');
      addLog(room, `${actor.name} ปล้น ${stolen} เหรียญจาก ${target.name}`, 'action');
      room.stage = { badge: 'ปล้นสำเร็จ', title: `${actor.name} ปล้น ${stolen} เหรียญจาก ${target.name}`, subtitle: 'กำลังเข้าสู่เทิร์นถัดไป...' };
    }
    broadcastRoom(room);
    scheduleRoom(room, () => nextTurn(room), 1000);
    return;
  }

  if (p.actionId === 'coup' || p.actionId === 'assassinate') {
    const label = p.actionId === 'coup' ? 'รัฐประหาร' : 'ลอบสังหาร';
    if (!target || !target.alive) {
      scheduleRoom(room, () => nextTurn(room), 700);
      return;
    }
    room.stage = { badge: label, title: `${target.name} ถูก${label}โดย ${actor.name}!`, subtitle: `${target.name} ต้องเสียอิทธิพล 1 ใบ` };
    broadcastRoom(room);
    scheduleRoom(room, () => {
      triggerLoseInfluence(room, target.id, `ถูก ${actor.name} ${label}`, () => {
        if (checkWinCondition(room)) return;
        scheduleRoom(room, () => nextTurn(room), 800);
      }, { attackerName: actor.name, attackerId: actor.id, method: label, effectType: p.actionId === 'assassinate' ? 'assassin' : 'coup' });
    }, 750);
    return;
  }

  if (p.actionId === 'exchange') {
    const drawn = [drawCard(room), drawCard(room)];
    const liveIndices = actor.cards.map((c, i) => (!c.revealed ? i : -1)).filter(i => i !== -1);
    const pool = [...liveIndices.map(i => actor.cards[i].role), ...drawn];

    if (actor.isBot || !actor.connected) {
      const rank = { duke: 5, captain: 4, contessa: 4, assassin: 3, ambassador: 2 };
      const sorted = [...pool].sort((a, b) => (rank[b] || 1) - (rank[a] || 1));
      const keep = sorted.slice(0, liveIndices.length);
      const ret = sorted.slice(liveIndices.length);
      liveIndices.forEach((ci, k) => { actor.cards[ci].role = keep[k]; });
      ret.forEach(r => returnCardToDeck(room, r));
      emitSfx(room, 'card');
      addLog(room, `${actor.name} เปลี่ยนการ์ดกับกองกลางเรียบร้อยแล้ว`, 'action');
      room.stage = { badge: 'เปลี่ยนการ์ด', title: `${actor.name} เปลี่ยนการ์ดเสร็จสิ้น`, subtitle: 'กำลังเข้าสู่เทิร์นถัดไป...' };
      broadcastRoom(room);
      scheduleRoom(room, () => nextTurn(room), 950);
    } else {
      room.phase = 'EXCHANGE_CHOICE';
      room.exchange = {
        playerId: actor.id,
        liveIndices,
        pool,
        keepCount: liveIndices.length
      };
      room.stage = {
        badge: 'ทูตเปลี่ยนการ์ด',
        title: `${actor.name} กำลังเลือกการ์ดจากกองกลาง...`,
        subtitle: 'รอเลือกการ์ดที่จะเก็บไว้บนมือ'
      };
      broadcastRoom(room);
    }
  }
}

function triggerLoseInfluence(room, playerId, reason, onDone, meta = null) {
  const player = room.players.find(p => p.id === playerId);
  if (!player) return onDone();

  const live = player.cards.map((c, idx) => ({ c, idx })).filter(x => !x.c.revealed);
  if (live.length === 0) {
    player.alive = false;
    return onDone();
  }

  if (live.length === 1) {
    const only = live[0];
    player.cards[only.idx].revealed = true;
    player.alive = false;
    emitSfx(room, 'lose');
    addLog(room, `${player.name} หงาย "${ROLE_NAMES_TH[only.c.role]}" และถูกกำจัดออกจากเกม!`, 'danger');

    // Track elimination & emit dramatic finisher overlay!
    const attacker = meta && meta.attackerId ? room.players.find(p => p.id === meta.attackerId) : null;
    if (attacker && attacker.id !== player.id) {
      attacker.eliminations = (attacker.eliminations || 0) + 1;
    }
    const remaining = alivePlayers(room);
    const isFinalDuel = remaining.length === 1;
    emitFinisher(room, {
      attackerName: meta?.attackerName || (remaining[0] ? remaining[0].name : 'ราชสำนัก'),
      victimName: player.name,
      method: meta?.method || reason,
      cardRole: only.c.role,
      cardRoleTh: ROLE_NAMES_TH[only.c.role],
      effectType: meta?.effectType || 'coup',
      isFinalDuel
    });

    broadcastRoom(room);
    // Pause slightly so everyone can enjoy the finisher cut-in!
    return scheduleRoom(room, () => onDone(), isFinalDuel ? 10800 : 10200);
  }

  if (player.isBot || !player.connected) {
    const priority = { contessa: 4, duke: 5, captain: 4, assassin: 3, ambassador: 2 };
    const sorted = [...live].sort((a, b) => (priority[a.c.role] || 2) - (priority[b.c.role] || 2));
    const pick = sorted[0];
    player.cards[pick.idx].revealed = true;
    emitSfx(room, 'lose');
    addLog(room, `${player.name} ยอมเสียการ์ด "${ROLE_NAMES_TH[pick.c.role]}" (เหลือ 1 ใบ)`, 'danger');
    if (meta && meta.effectType) {
      emitFinisher(room, {
        attackerName: meta.attackerName || 'ราชสำนัก',
        victimName: player.name,
        method: meta.method || reason,
        cardRole: pick.c.role,
        cardRoleTh: ROLE_NAMES_TH[pick.c.role],
        effectType: meta.effectType,
        isFinalDuel: false,
        isFirstLoss: true
      });
      broadcastRoom(room);
      return scheduleRoom(room, () => onDone(), 10200);
    }
    broadcastRoom(room);
    return onDone();
  }

  room.phase = 'LOSE_INFLUENCE';
  room.loseInfluence = { playerId: player.id, reason, onDone, meta: meta || null };
  room.stage = {
    badge: 'เสียอิทธิพล',
    title: `${player.name} ต้องเลือกการ์ดทิ้ง 1 ใบ`,
    subtitle: reason
  };
  broadcastRoom(room);
}

// =========================================================
// BOT AI HELPERS
// =========================================================
function aiTakeTurn(room, bot) {
  if (room.phase !== 'TURN_SELECT') return;
  const others = room.players.filter(p => p.alive && p.id !== bot.id);
  if (others.length === 0) return;

  const pickTarget = (filterFn = () => true) => {
    const pool = others.filter(filterFn);
    if (pool.length === 0) return null;
    pool.sort((a, b) => (liveCards(b).length - liveCards(a).length) || (b.coins - a.coins));
    return pool[0].id;
  };

  if (bot.coins >= 10 || (bot.coins >= 7 && Math.random() < 0.8)) {
    return declareAction(room, bot.id, 'coup', pickTarget());
  }
  if (bot.coins >= 3 && (playerHasRole(bot, 'assassin') || Math.random() < 0.25)) {
    if (Math.random() < 0.72) return declareAction(room, bot.id, 'assassinate', pickTarget());
  }
  if (playerHasRole(bot, 'duke') && Math.random() < 0.8) {
    return declareAction(room, bot.id, 'tax');
  }
  const stealTarget = pickTarget(p => p.coins >= 2);
  if (stealTarget && (playerHasRole(bot, 'captain') || Math.random() < 0.2)) {
    if (Math.random() < 0.65) return declareAction(room, bot.id, 'steal', stealTarget);
  }
  if (countRevealedRole(room, 'duke') < 3 && Math.random() < 0.28) {
    return declareAction(room, bot.id, 'tax');
  }
  if (playerHasRole(bot, 'ambassador') && Math.random() < 0.45) {
    return declareAction(room, bot.id, 'exchange');
  }
  return declareAction(room, bot.id, Math.random() < 0.5 ? 'foreign_aid' : 'income');
}

function aiShouldChallenge(room, bot, claimedRole, affectedId, kind) {
  const known = countRevealedRole(room, claimedRole) + liveCards(bot).filter(c => c.role === claimedRole).length;
  if (known >= 3) return true;
  let prob = 0.22;
  if (known === 2) prob += 0.30;
  if (bot.id === affectedId) prob += 0.14;
  if (kind === 'block' && bot.id === room.pending.actorId) prob += 0.12;
  if (liveCards(bot).length === 1) prob *= 0.55;
  return Math.random() < prob;
}

function aiChooseBlock(room, bot, act) {
  for (const r of act.blockRoles) {
    if (playerHasRole(bot, r)) {
      return (act.id === 'foreign_aid' && Math.random() > 0.85) ? null : r;
    }
  }
  if (act.id === 'assassinate' && liveCards(bot).length === 1 && countRevealedRole(room, 'contessa') < 3) {
    return Math.random() < 0.65 ? 'contessa' : null;
  }
  if (act.id === 'steal' && Math.random() < 0.22) {
    return Math.random() < 0.5 ? 'captain' : 'ambassador';
  }
  return null;
}

// =========================================================
// SOCKET.IO HANDLERS
// =========================================================
io.on('connection', (socket) => {
  let currentRoomCode = null;
  let currentPlayerId = null;

  socket.on('create_room', ({ name }, cb) => {
    const cleanName = (name || '').trim().slice(0, 18) || 'ผู้บัญชาการ';
    const code = generateRoomCode();
    const playerId = 'p_' + Math.random().toString(36).slice(2, 10);

    const room = {
      code,
      hostId: playerId,
      phase: 'LOBBY',
      turnNumber: 0,
      currentIdx: 0,
      deck: [],
      players: [{
        id: playerId,
        socketId: socket.id,
        name: cleanName,
        isBot: false,
        connected: true,
        coins: 2,
        alive: true,
      wins: 0,
      eliminations: 0,
      challengesWon: 0,
        cards: []
      }],
      pending: null,
      loseInfluence: null,
      exchange: null,
      winnerId: null,
      stage: { badge: 'ห้องรอ', title: 'รอผู้เล่นเข้าร่วม', subtitle: 'แชร์รหัสห้องให้เพื่อน แล้วกดเริ่มเกม' },
      logs: [],
      chat: [],
      timers: [],
      reactionTimer: null,
      deadline: null
    };

    rooms.set(code, room);
    currentRoomCode = code;
    currentPlayerId = playerId;
    socket.join(code);

    if (typeof cb === 'function') cb({ ok: true, code, playerId });
    broadcastRoom(room);
  });

  socket.on('join_room', ({ code, name }, cb) => {
    const cleanCode = (code || '').trim().toUpperCase();
    const cleanName = (name || '').trim().slice(0, 18) || 'ผู้ท้าชิง';
    const room = rooms.get(cleanCode);

    if (!room) {
      return cb && cb({ ok: false, error: 'ไม่พบห้องรหัสนี้ กรุณาตรวจสอบอีกครั้ง' });
    }
    if (room.phase !== 'LOBBY') {
      return cb && cb({ ok: false, error: 'ห้องนี้เริ่มเกมไปแล้ว ไม่สามารถเข้าร่วมระหว่างเกมได้' });
    }
    if (room.players.length >= 6) {
      return cb && cb({ ok: false, error: 'ห้องเต็มแล้ว (สูงสุด 6 คน)' });
    }

    const playerId = 'p_' + Math.random().toString(36).slice(2, 10);
    room.players.push({
      id: playerId,
      socketId: socket.id,
      name: cleanName,
      isBot: false,
      connected: true,
      coins: 2,
      alive: true,
      wins: 0,
      eliminations: 0,
      challengesWon: 0,
      cards: []
    });

    currentRoomCode = cleanCode;
    currentPlayerId = playerId;
    socket.join(cleanCode);

    if (typeof cb === 'function') cb({ ok: true, code: cleanCode, playerId });
    broadcastRoom(room);
  });

  socket.on('add_bot', () => {
    const room = rooms.get(currentRoomCode);
    if (!room || room.hostId !== currentPlayerId || room.phase !== 'LOBBY') return;
    if (room.players.length >= 6) return;

    const usedNames = new Set(room.players.map(p => p.name));
    const botName = BOT_NAMES.find(n => !usedNames.has(n)) || `บอท #${room.players.length}`;
    room.players.push({
      id: 'bot_' + Math.random().toString(36).slice(2, 8),
      socketId: null,
      name: botName,
      isBot: true,
      connected: true,
      coins: 2,
      alive: true,
      wins: 0,
      eliminations: 0,
      challengesWon: 0,
      cards: []
    });
    broadcastRoom(room);
  });

  socket.on('remove_bot', ({ botId }) => {
    const room = rooms.get(currentRoomCode);
    if (!room || room.hostId !== currentPlayerId || room.phase !== 'LOBBY') return;
    room.players = room.players.filter(p => !(p.isBot && p.id === botId));
    broadcastRoom(room);
  });

  socket.on('start_game', () => {
    const room = rooms.get(currentRoomCode);
    if (!room || room.hostId !== currentPlayerId) return;
    if (room.players.length < 2) return;
    startGame(room);
  });

  socket.on('declare_action', ({ actionId, targetId }) => {
    const room = rooms.get(currentRoomCode);
    if (!room) return;
    declareAction(room, currentPlayerId, actionId, targetId || null);
  });

  socket.on('challenge', () => {
    const room = rooms.get(currentRoomCode);
    if (!room) return;
    if (room.phase === 'ACTION_CHALLENGE') {
      handleChallenge(room, currentPlayerId, 'action');
    } else if (room.phase === 'BLOCK_CHALLENGE') {
      handleChallenge(room, currentPlayerId, 'block');
    }
  });

  socket.on('block', ({ roleId }) => {
    const room = rooms.get(currentRoomCode);
    if (!room) return;
    handleBlock(room, currentPlayerId, roleId);
  });

  socket.on('pass', () => {
    const room = rooms.get(currentRoomCode);
    if (!room) return;
    handlePass(room, currentPlayerId);
  });

  socket.on('choose_lose_card', ({ cardIndex }) => {
    const room = rooms.get(currentRoomCode);
    if (!room || room.phase !== 'LOSE_INFLUENCE' || !room.loseInfluence) return;
    if (room.loseInfluence.playerId !== currentPlayerId) return;

    const player = room.players.find(p => p.id === currentPlayerId);
    const card = player && player.cards[cardIndex];
    if (!card || card.revealed) return;

    card.revealed = true;
    if (liveCards(player).length === 0) player.alive = false;
    emitSfx(room, 'lose');
    addLog(room, `${player.name} ยอมเสียการ์ด "${ROLE_NAMES_TH[card.role]}"`, 'danger');

    const done = room.loseInfluence.onDone;
    const meta = room.loseInfluence.meta;
    room.loseInfluence = null;
    if (meta && meta.effectType) {
      emitFinisher(room, {
        attackerName: meta.attackerName || 'ราชสำนัก',
        victimName: player.name,
        method: meta.method || 'เสียอิทธิพล',
        cardRole: card.role,
        cardRoleTh: ROLE_NAMES_TH[card.role],
        effectType: meta.effectType,
        isFinalDuel: false,
        isFirstLoss: true
      });
      broadcastRoom(room);
      return scheduleRoom(room, () => { if (typeof done === 'function') done(); }, 10200);
    }
    broadcastRoom(room);
    if (typeof done === 'function') done();
  });

  socket.on('confirm_exchange', ({ selectedIndices }) => {
    const room = rooms.get(currentRoomCode);
    if (!room || room.phase !== 'EXCHANGE_CHOICE' || !room.exchange) return;
    if (room.exchange.playerId !== currentPlayerId) return;

    const ex = room.exchange;
    if (!Array.isArray(selectedIndices) || selectedIndices.length !== ex.keepCount) return;
    const unique = new Set(selectedIndices);
    if (unique.size !== ex.keepCount) return;
    if ([...unique].some(i => i < 0 || i >= ex.pool.length)) return;

    const player = room.players.find(p => p.id === currentPlayerId);
    const kept = [...unique].map(i => ex.pool[i]);
    const returned = ex.pool.filter((_, i) => !unique.has(i));

    ex.liveIndices.forEach((ci, k) => {
      player.cards[ci].role = kept[k];
    });
    returned.forEach(r => returnCardToDeck(room, r));

    room.exchange = null;
    emitSfx(room, 'card');
    addLog(room, `${player.name} เปลี่ยนการ์ดกับกองกลางเรียบร้อยแล้ว`, 'action');
    room.stage = { badge: 'เปลี่ยนการ์ด', title: `${player.name} เปลี่ยนการ์ดเสร็จสิ้น`, subtitle: 'กำลังเข้าสู่เทิร์นถัดไป...' };
    broadcastRoom(room);
    scheduleRoom(room, () => nextTurn(room), 800);
  });

  socket.on('return_to_lobby', () => {
    const room = rooms.get(currentRoomCode);
    if (!room) return;
    if (room.hostId !== currentPlayerId) return;
    clearRoomTimers(room);
    room.phase = 'LOBBY';
    room.pending = null;
    room.loseInfluence = null;
    room.exchange = null;
    room.winnerId = null;
    room.players.forEach(p => {
      p.alive = true;
      p.coins = 2;
      p.cards = [];
    });
    room.stage = { badge: 'ห้องรอ', title: 'รอผู้เล่นเข้าร่วม', subtitle: 'แชร์รหัสห้องให้เพื่อน แล้วกดเริ่มเกม' };
    addLog(room, 'หัวหน้าห้องพากลับสู่หน้าห้องรอ (Lobby)', 'normal');
    broadcastRoom(room);
  });

  socket.on('leave_room', () => {
    if (!currentRoomCode || !currentPlayerId) return;
    const room = rooms.get(currentRoomCode);
    const oldCode = currentRoomCode;
    const oldPid = currentPlayerId;
    socket.leave(oldCode);
    currentRoomCode = null;
    currentPlayerId = null;
    if (!room) return;

    const player = room.players.find(p => p.id === oldPid);
    if (!player) return;

    if (room.phase === 'LOBBY') {
      room.players = room.players.filter(p => p.id !== oldPid);
    } else {
      player.connected = false;
      player.socketId = null;
      addLog(room, `${player.name} ออกจากห้องกลับหน้าแรก (AI จะเล่นแทนชั่วคราว)`, 'normal');
      if (room.pending && room.pending.eligibleIds.includes(player.id)) {
        handlePass(room, player.id);
      }
      if (room.phase === 'TURN_SELECT' && room.players[room.currentIdx]?.id === player.id) {
        scheduleRoom(room, () => aiTakeTurn(room, player), 600);
      }
    }

    const remainingHumans = room.players.filter(p => !p.isBot && (room.phase === 'LOBBY' || p.connected));
    if (remainingHumans.length === 0) {
      clearRoomTimers(room);
      rooms.delete(oldCode);
      return;
    }
    if (room.hostId === oldPid) {
      room.hostId = remainingHumans[0].id;
    }
    broadcastRoom(room);
  });

  socket.on('send_chat', ({ text }) => {
    const room = rooms.get(currentRoomCode);
    if (!room) return;
    const clean = (text || '').trim().slice(0, 140);
    if (!clean) return;
    const sender = room.players.find(p => p.id === currentPlayerId);
    if (!sender) return;
    room.chat.push({
      sender: sender.name,
      text: clean,
      time: new Date().toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })
    });
    if (room.chat.length > 50) room.chat.shift();
    broadcastRoom(room);
  });

  socket.on('disconnect', () => {
    if (!currentRoomCode || !currentPlayerId) return;
    const room = rooms.get(currentRoomCode);
    if (!room) return;

    const player = room.players.find(p => p.id === currentPlayerId);
    if (!player) return;

    if (room.phase === 'LOBBY') {
      room.players = room.players.filter(p => p.id !== currentPlayerId);
      const remainingHumans = room.players.filter(p => !p.isBot);
      if (remainingHumans.length === 0) {
        clearRoomTimers(room);
        rooms.delete(currentRoomCode);
        return;
      }
      if (room.hostId === currentPlayerId) {
        room.hostId = remainingHumans[0].id;
      }
      broadcastRoom(room);
    } else {
      player.connected = false;
      player.socketId = null;
      addLog(room, `${player.name} หลุดการเชื่อมต่อ (ระบบจะเล่นแทนอัตโนมัติ)`, 'normal');
      const remainingHumans = room.players.filter(p => !p.isBot && p.connected);
      if (remainingHumans.length === 0) {
        clearRoomTimers(room);
        rooms.delete(currentRoomCode);
        return;
      }
      if (room.hostId === currentPlayerId) {
        room.hostId = remainingHumans[0].id;
      }
      // If it was their turn or reaction, unblock smoothly
      if (room.pending && room.pending.eligibleIds.includes(player.id)) {
        handlePass(room, player.id);
      }
      if (room.phase === 'TURN_SELECT' && room.players[room.currentIdx]?.id === player.id) {
        scheduleRoom(room, () => aiTakeTurn(room, player), 600);
      }
      broadcastRoom(room);
    }
  });
});

server.listen(PORT, () => {
  console.log(`COUP Online server listening on http://localhost:${PORT}`);
});
