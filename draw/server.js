// 你画我猜 · 网页画板服务
//
// 一个房间 = 一个群的一局游戏。群友点开链接填昵称就进房，轮流当画手在画板上画，
// 其他人在下面打字猜；题目由服务端随机抽取（只发给画手）。
//
// 端口只监听 127.0.0.1，由 nginx 反向代理到 /draw/。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.DRAW_PORT ?? 3101);
const HOST = process.env.DRAW_HOST ?? '127.0.0.1';
const PUBLIC_DIR = path.join(HERE, 'public');

const WORDS = [
  '太阳', '月亮', '彩虹', '雪人', '雨伞', '气球', '蛋糕', '冰淇淋', '西瓜', '苹果',
  '香蕉', '葡萄', '猫', '狗', '兔子', '熊猫', '大象', '长颈鹿', '企鹅', '章鱼',
  '蝴蝶', '乌龟', '蜗牛', '鲨鱼', '恐龙', '飞机', '火车', '自行车', '轮船', '热气球',
  '房子', '桥', '灯塔', '城堡', '帐篷', '钥匙', '眼镜', '帽子', '雨靴', '口罩',
  '手机', '电脑', '键盘', '台灯', '闹钟', '剪刀', '梳子', '牙刷', '杯子', '锅',
  '吉他', '钢琴', '篮球', '足球', '风筝', '秋千', '滑梯', '摩天轮', '烟花', '星星',
  '火锅', '寿司', '汉堡', '面条', '饺子', '糖葫芦', '奶茶', '咖啡', '辣椒', '菠萝',
  '医生', '警察', '消防员', '宇航员', '厨师', '老师', '理发师', '魔术师', '潜水艇', '望远镜',
];

const ROUND_MS = 90_000;
const REVEAL_MS = 2_500;
const IDLE_ROOM_MS = 6 * 3600_000;

const rooms = new Map();

const pick = (list) => list[Math.floor(Math.random() * list.length)];
const now = () => Date.now();
const newId = () => crypto.randomBytes(6).toString('hex');

function roomCode() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  do {
    s = Array.from({ length: 5 }, () => abc[Math.floor(Math.random() * abc.length)]).join('');
  } while (rooms.has(s));
  return s;
}

function createRoom({ groupKey = '', seedWord = '' } = {}) {
  const code = roomCode();
  const room = {
    code,
    groupKey,
    seedWord,
    createdAt: now(),
    phase: 'lobby', // lobby | drawing | reveal
    round: 0,
    word: '',
    used: new Set(),
    drawerId: '',
    endAt: 0,
    timer: null,
    revealTimer: null,
    players: new Map(), // id -> {id,name,score,ws,online}
    strokes: [], // 当前这轮已经画的东西（重连时回放）
  };
  rooms.set(code, room);
  return room;
}

function publicState(room, forId) {
  const players = [...room.players.values()]
    .map((p) => ({ id: p.id, name: p.name, score: p.score, online: p.online }))
    .sort((a, b) => b.score - a.score);
  return {
    t: 'state',
    code: room.code,
    phase: room.phase,
    round: room.round,
    drawerId: room.drawerId,
    endAt: room.endAt,
    players,
    word: forId && forId === room.drawerId ? room.word : '',
    wordLen: room.word ? [...room.word].length : 0,
  };
}

function broadcast(room, msg) {
  const data = JSON.stringify(msg);
  for (const p of room.players.values()) {
    if (p.ws && p.ws.readyState === 1) p.ws.send(data);
  }
}

function broadcastState(room) {
  for (const p of room.players.values()) {
    if (p.ws && p.ws.readyState === 1) p.ws.send(JSON.stringify(publicState(room, p.id)));
  }
}

function sys(room, text) {
  broadcast(room, { t: 'chat', from: '', name: '系统', text });
}

function nextDrawer(room) {
  const online = [...room.players.values()].filter((p) => p.online);
  if (!online.length) return '';
  const idx = online.findIndex((p) => p.id === room.drawerId);
  const next = online[(idx + 1) % online.length];
  return next.id;
}

function startRound(room) {
  clearTimeout(room.timer);
  clearTimeout(room.revealTimer);
  const online = [...room.players.values()].filter((p) => p.online);
  if (online.length < 2) {
    room.phase = 'lobby';
    broadcastState(room);
    sys(room, '至少要有 2 个人在线才能开始，把链接发到群里喊人吧。');
    return;
  }
  let word = room.used.size === 0 && room.seedWord ? room.seedWord : pick(WORDS);
  for (let i = 0; i < 30 && room.used.has(word); i += 1) word = pick(WORDS);
  if (room.used.size >= WORDS.length - 5) room.used.clear();
  room.used.add(word);
  room.word = word;
  room.round += 1;
  room.drawerId = nextDrawer(room) || online[0].id;
  room.strokes = [];
  room.phase = 'drawing';
  room.endAt = now() + ROUND_MS;
  broadcast(room, { t: 'clear' });
  broadcastState(room);
  const drawer = room.players.get(room.drawerId);
  sys(room, `第 ${room.round} 轮：${drawer?.name ?? '?'} 画，其他人抢答（90 秒，${[...word].length} 个字）。`);
  room.timer = setTimeout(() => endRound(room, '时间到'), ROUND_MS);
  room.timer.unref?.();
}

function endRound(room, why) {
  if (room.phase !== 'drawing') return;
  clearTimeout(room.timer);
  room.phase = 'reveal';
  broadcast(room, { t: 'reveal', word: room.word, why });
  broadcastState(room);
  room.revealTimer = setTimeout(() => {
    if (!rooms.has(room.code)) return;
    startRound(room);
  }, REVEAL_MS);
  room.revealTimer.unref?.();
}

function joinPlayer(room, name, ws) {
  // 同名视为同一个人重连
  let player = [...room.players.values()].find((p) => p.name === name);
  if (!player) {
    player = { id: newId(), name, score: 0, ws: null, online: true };
    room.players.set(player.id, player);
    sys(room, `${name} 进来了`);
  }
  if (player.ws && player.ws !== ws && player.ws.readyState === 1) {
    try {
      player.ws.send(JSON.stringify({ t: 'kicked', reason: '同一名字在别处打开了' }));
      player.ws.close();
    } catch {}
  }
  player.ws = ws;
  player.online = true;
  ws.playerId = player.id;
  ws.roomCode = room.code;
  ws.send(JSON.stringify({ t: 'hello', id: player.id, code: room.code }));
  ws.send(JSON.stringify(publicState(room, player.id)));
  // 重连时把这轮已经画好的笔画补上
  if (room.phase === 'drawing') {
    for (const seg of room.strokes) ws.send(JSON.stringify({ t: 'stroke', seg }));
  }
  broadcastState(room);
  return player;
}

function handleGuess(room, player, text) {
  const clean = String(text ?? '').trim().slice(0, 40);
  if (!clean) return;
  if (room.phase !== 'drawing') return;
  if (player.id === room.drawerId) {
    broadcast(room, { t: 'chat', from: player.id, name: player.name, text: clean, self: true });
    return;
  }
  const norm = (s) => String(s).toLowerCase().replace(/[\s，。！？、,.!?~～…—\-_/\\'"“”‘’()（）[\]【】]+/g, '');
  const guess = norm(clean);
  const target = norm(room.word);
  const hit = guess === target || (guess.includes(target) && guess.length <= target.length + 2);
  broadcast(room, { t: 'chat', from: player.id, name: player.name, text: clean });
  if (hit) {
    player.score += 10;
    const drawer = room.players.get(room.drawerId);
    if (drawer) drawer.score += 5;
    sys(room, `${player.name} 猜中了「${room.word}」！+10（画手 ${drawer?.name ?? ''} +5）`);
    endRound(room, `${player.name} 猜中了`);
    return;
  }
  // 猜错也提示"接近"：字数对、且有一半以上字重合
  if (target.length > 1 && guess.includes(target[0])) {
    sys(room, `${player.name} 猜得挺接近了…`);
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (req.method === 'POST' && url.pathname === '/api/rooms') {
    let body = '';
    for await (const chunk of req) body += chunk;
    let payload = {};
    try {
      payload = body ? JSON.parse(body) : {};
    } catch {}
    const room = createRoom({ groupKey: String(payload.groupKey ?? ''), seedWord: String(payload.seedWord ?? '') });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ code: room.code }));
    return;
  }
  if (req.method === 'GET' && url.pathname.startsWith('/api/rooms/')) {
    const code = url.pathname.split('/')[3]?.toUpperCase();
    const room = rooms.get(code);
    res.writeHead(room ? 200 : 404, { 'content-type': 'application/json' });
    res.end(JSON.stringify(room ? publicState(room, '') : { error: 'no room' }));
    return;
  }
  if (req.method === 'GET' && url.pathname === '/healthz') {
    res.writeHead(200);
    res.end('ok');
    return;
  }
  // 静态文件（/draw/ 前缀由 nginx 去掉，这里按根路径处理）
  const rel = url.pathname === '/' || url.pathname === '' ? 'index.html' : url.pathname.replace(/^\/+/, '');
  const file = path.join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('forbidden');
    return;
  }
  fs.readFile(file, (err, buf) => {
    if (err) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    const ext = path.extname(file);
    const type = ext === '.html' ? 'text/html; charset=utf-8' : ext === '.js' ? 'text/javascript; charset=utf-8' : ext === '.css' ? 'text/css; charset=utf-8' : 'application/octet-stream';
    res.writeHead(200, { 'content-type': type });
    res.end(buf);
  });
});

const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws, req) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const code = String(url.searchParams.get('room') ?? '').toUpperCase();
  const room = rooms.get(code);
  if (!room) {
    ws.send(JSON.stringify({ t: 'error', text: '房间不存在或已结束' }));
    ws.close();
    return;
  }
  ws.isAlive = true;
  ws.on('pong', () => {
    ws.isAlive = true;
  });

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    const player = ws.playerId ? room.players.get(ws.playerId) : null;
    if (msg.t === 'join') {
      const name = String(msg.name ?? '').trim().slice(0, 12) || `玩家${Math.floor(Math.random() * 900 + 100)}`;
      joinPlayer(room, name, ws);
      return;
    }
    if (!player) return;
    if (msg.t === 'stroke' && player.id === room.drawerId && room.phase === 'drawing') {
      const s = msg.seg;
      if (!s || !Number.isFinite(s.x1)) return;
      room.strokes.push(s);
      if (room.strokes.length > 6000) room.strokes.splice(0, 1000);
      broadcast(room, { t: 'stroke', seg: s });
      return;
    }
    if (msg.t === 'clear' && player.id === room.drawerId) {
      room.strokes = [];
      broadcast(room, { t: 'clear' });
      return;
    }
    if (msg.t === 'guess') {
      handleGuess(room, player, msg.text);
      return;
    }
    if (msg.t === 'start') {
      if (room.phase === 'drawing') return;
      startRound(room);
      return;
    }
  });

  ws.on('close', () => {
    const player = ws.playerId ? room.players.get(ws.playerId) : null;
    if (player && player.ws === ws) {
      player.online = false;
      player.ws = null;
      broadcastState(room);
      setTimeout(() => {
        if (player.ws) return;
        if (room.phase === 'drawing' && player.id === room.drawerId) {
          sys(room, '画手掉线了，这轮作废。');
          endRound(room, '画手掉线');
        }
      }, 8000).unref?.();
    }
  });
});

// 心跳 + 房间回收
setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    try {
      ws.ping();
    } catch {}
  }
  for (const [code, room] of rooms) {
    if (now() - room.createdAt > IDLE_ROOM_MS && ![...room.players.values()].some((p) => p.online)) {
      clearTimeout(room.timer);
      clearTimeout(room.revealTimer);
      rooms.delete(code);
    }
  }
}, 30_000).unref?.();

server.listen(PORT, HOST, () => {
  console.log(`[draw] 画板服务已启动：http://${HOST}:${PORT}/`);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    for (const room of rooms.values()) {
      clearTimeout(room.timer);
      clearTimeout(room.revealTimer);
    }
    process.exit(0);
  });
}
