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
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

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

const PY = process.env.DRAW_PY ?? 'python3';
const VISION = {
  keyFile: process.env.DRAW_VISION_KEY ?? '/opt/nimuqdock/vision-api-key.txt',
  baseUrl: process.env.DRAW_VISION_BASE ?? 'https://open.bigmodel.cn/api/paas/v4',
  model: process.env.DRAW_VISION_MODEL ?? 'glm-4v-flash',
  timeoutMs: Number(process.env.DRAW_VISION_TIMEOUT ?? 25000),
};

const BOT_ID = 'bot';
const BOT_NAME = '小鲸鱼';

// —— 机器人画手：用笔画拼出简单图形（不调用任何生图接口）——
function pen() {
  const segs = [];
  const line = (x1, y1, x2, y2, w = 7, c = '#2b2b2b') =>
    segs.push({ x1: Math.round(x1), y1: Math.round(y1), x2: Math.round(x2), y2: Math.round(y2), w, c });
  const arc = (cx, cy, r, a0, a1, w = 7, c = '#2b2b2b', steps = 22) => {
    let px = cx + Math.cos(a0) * r;
    let py = cy + Math.sin(a0) * r;
    for (let i = 1; i <= steps; i += 1) {
      const a = a0 + ((a1 - a0) * i) / steps;
      const nx = cx + Math.cos(a) * r;
      const ny = cy + Math.sin(a) * r;
      line(px, py, nx, ny, w, c);
      px = nx;
      py = ny;
    }
  };
  const circle = (cx, cy, r, w = 7, c = '#2b2b2b') => arc(cx, cy, r, 0, Math.PI * 2, w, c, 40);
  const poly = (pts, w = 7, c = '#2b2b2b', close = false) => {
    for (let i = 1; i < pts.length; i += 1) line(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], w, c);
    if (close) line(pts[pts.length - 1][0], pts[pts.length - 1][1], pts[0][0], pts[0][1], w, c);
  };
  const dot = (cx, cy, r = 5, c = '#2b2b2b') => {
    for (let i = 0; i < 8; i += 1) {
      const a = (i / 8) * Math.PI * 2;
      line(cx, cy, cx + Math.cos(a) * r, cy + Math.sin(a) * r, 9, c);
    }
  };
  return { segs, line, arc, circle, poly, dot };
}

const DOODLES = {
  太阳: (p) => { p.circle(400, 300, 78); for (let i = 0; i < 12; i += 1) { const a = (i / 12) * Math.PI * 2; p.line(400 + Math.cos(a) * 105, 300 + Math.sin(a) * 105, 400 + Math.cos(a) * 145, 300 + Math.sin(a) * 145); } },
  月亮: (p) => { p.arc(400, 300, 95, Math.PI * 0.45, Math.PI * 1.55); p.arc(445, 300, 95, Math.PI * 1.55, Math.PI * 0.45); },
  星星: (p) => { const pts = []; for (let i = 0; i < 10; i += 1) { const r = i % 2 ? 45 : 110; const a = -Math.PI / 2 + (i / 10) * Math.PI * 2; pts.push([400 + Math.cos(a) * r, 300 + Math.sin(a) * r]); } p.poly(pts, 7, '#2b2b2b', true); },
  房子: (p) => { p.poly([[300, 300], [500, 300], [500, 470], [300, 470]], 7, '#2b2b2b', true); p.poly([[275, 300], [400, 200], [525, 300]]); p.poly([[375, 470], [375, 380], [425, 380], [425, 470]]); p.poly([[320, 335], [360, 335], [360, 370], [320, 370]], 5, '#2b2b2b', true); },
  树: (p) => { p.line(400, 470, 400, 350); p.circle(400, 285, 85); p.circle(330, 330, 55); p.circle(470, 330, 55); },
  花: (p) => { p.line(400, 470, 400, 330); for (let i = 0; i < 5; i += 1) { const a = -Math.PI / 2 + (i / 5) * Math.PI * 2; p.circle(400 + Math.cos(a) * 52, 285 + Math.sin(a) * 52, 30); } p.circle(400, 285, 20); p.arc(400, 380, 40, Math.PI * 0.1, Math.PI * 0.9); },
  猫: (p) => { p.circle(400, 320, 95); p.poly([[330, 250], [355, 185], [390, 240]]); p.poly([[470, 250], [445, 185], [410, 240]]); p.dot(360, 305, 6); p.dot(440, 305, 6); p.poly([[385, 345], [415, 345], [400, 360]], 5, '#2b2b2b', true); p.line(300, 330, 240, 315); p.line(300, 350, 240, 355); p.line(500, 330, 560, 315); p.line(500, 350, 560, 355); },
  鱼: (p) => { const pts = []; for (let i = 0; i < 32; i += 1) { const a = (i / 32) * Math.PI * 2; pts.push([400 + Math.cos(a) * 120, 310 + Math.sin(a) * 70]); } p.poly(pts, 7, '#2b2b2b', true); p.poly([[520, 310], [595, 255], [595, 365]], 7, '#2b2b2b', true); p.dot(345, 295, 5); p.arc(430, 250, 30, Math.PI * 0.2, Math.PI * 0.8); },
  鸟: (p) => { p.circle(380, 300, 70); p.circle(455, 265, 42); p.poly([[497, 265], [545, 250], [497, 235]], 6, '#2b2b2b', true); p.dot(462, 258, 4); p.arc(370, 320, 55, Math.PI * 0.9, Math.PI * 1.9); p.line(370, 368, 362, 430); p.line(400, 368, 408, 430); },
  汽车: (p) => { p.poly([[250, 355], [255, 290], [340, 290], [375, 240], [470, 240], [505, 290], [550, 295], [550, 355]], 7, '#2b2b2b', true); p.poly([[350, 288], [382, 250], [462, 250], [490, 288]], 5, '#2b2b2b', true); p.circle(320, 365, 32); p.circle(490, 365, 32); },
  船: (p) => { p.poly([[230, 380], [570, 380], [505, 445], [295, 445]], 7, '#2b2b2b', true); p.line(400, 380, 400, 180); p.poly([[400, 195], [400, 355], [505, 355]], 7, '#2b2b2b', true); },
  雨伞: (p) => { p.arc(400, 320, 140, Math.PI, Math.PI * 2, 7, '#2b2b2b', 26); for (let i = 1; i < 5; i += 1) { const a = Math.PI + (i / 5) * Math.PI; p.line(400, 320, 400 + Math.cos(a) * 140, 320 + Math.sin(a) * 140); } p.line(400, 320, 400, 470); p.arc(370, 470, 30, 0, Math.PI); },
  气球: (p) => { p.circle(400, 270, 90); p.poly([[390, 360], [410, 360], [400, 380]], 5, '#2b2b2b', true); p.arc(430, 420, 70, Math.PI * 0.7, Math.PI * 1.7); },
  蛋糕: (p) => { p.poly([[300, 430], [500, 430], [500, 350], [300, 350]], 7, '#2b2b2b', true); p.poly([[320, 350], [480, 350], [480, 300], [320, 300]], 7, '#2b2b2b', true); p.line(400, 300, 400, 255); p.arc(400, 240, 15, 0, Math.PI * 2, 5); },
  苹果: (p) => { p.circle(400, 330, 100); p.line(400, 232, 410, 190); p.poly([[410, 205], [455, 185], [450, 220]], 5, '#2b2b2b', true); },
  香蕉: (p) => { p.arc(400, 250, 130, Math.PI * 0.15, Math.PI * 0.85, 8); p.arc(400, 268, 130, Math.PI * 0.85, Math.PI * 0.15, 8); },
  西瓜: (p) => { p.arc(400, 350, 150, Math.PI, Math.PI * 2, 8, '#2b2b2b', 30); p.line(250, 350, 550, 350); p.dot(350, 400, 4); p.dot(420, 415, 4); p.dot(470, 385, 4); },
  冰淇淋: (p) => { p.poly([[350, 330], [450, 330], [400, 470]], 7, '#2b2b2b', true); p.circle(400, 300, 52); p.circle(400, 235, 40); },
  杯子: (p) => { p.poly([[330, 270], [470, 270], [455, 450], [345, 450]], 7, '#2b2b2b', true); p.arc(470, 340, 45, -Math.PI / 2, Math.PI / 2, 7); p.line(360, 240, 360, 210); p.line(400, 240, 400, 205); p.line(440, 240, 440, 210); },
  书: (p) => { p.poly([[280, 250], [400, 270], [400, 460], [280, 440]], 7, '#2b2b2b', true); p.poly([[520, 250], [400, 270], [400, 460], [520, 440]], 7, '#2b2b2b', true); p.line(400, 270, 400, 460); },
  铅笔: (p) => { p.poly([[300, 300], [520, 300], [520, 355], [300, 355]], 7, '#2b2b2b', true); p.poly([[300, 300], [240, 327], [300, 355]], 7, '#2b2b2b', true); p.line(480, 300, 480, 355); },
  眼镜: (p) => { p.circle(330, 320, 65); p.circle(470, 320, 65); p.line(395, 320, 405, 320); p.line(265, 305, 215, 285); p.line(535, 305, 585, 285); },
  帽子: (p) => { p.arc(400, 340, 110, Math.PI, Math.PI * 2, 8, '#2b2b2b', 24); p.line(230, 340, 570, 340); p.line(300, 320, 300, 250); p.line(500, 320, 500, 250); },
  钥匙: (p) => { p.circle(330, 300, 55); p.line(385, 300, 560, 300); p.line(520, 300, 520, 350); p.line(560, 300, 560, 350); },
  钟: (p) => { p.circle(400, 310, 120); p.line(400, 310, 400, 230); p.line(400, 310, 465, 340); for (let i = 0; i < 12; i += 1) { const a = (i / 12) * Math.PI * 2; p.line(400 + Math.cos(a) * 100, 310 + Math.sin(a) * 100, 400 + Math.cos(a) * 112, 310 + Math.sin(a) * 112, 5); } },
  手机: (p) => { p.poly([[320, 190], [480, 190], [480, 450], [320, 450]], 8, '#2b2b2b', true); p.poly([[335, 215], [465, 215], [465, 415], [335, 415]], 4, '#2b2b2b', true); p.line(370, 432, 430, 432); },
  灯泡: (p) => { p.circle(400, 280, 95); p.poly([[355, 355], [445, 355], [435, 400], [365, 400]], 6, '#2b2b2b', true); p.line(370, 415, 430, 415); p.line(370, 430, 430, 430); },
  云: (p) => { p.circle(330, 320, 70); p.circle(400, 285, 90); p.circle(475, 320, 70); p.line(262, 380, 540, 380); },
  山: (p) => { p.poly([[220, 430], [350, 230], [470, 430]], 7, '#2b2b2b', true); p.poly([[400, 430], [520, 280], [620, 430]], 7, '#2b2b2b', true); p.circle(560, 170, 45); },
  彩虹: (p) => { for (let i = 0; i < 3; i += 1) p.arc(400, 430, 150 - i * 34, Math.PI, Math.PI * 2, 8, '#2b2b2b', 26); },
  雪人: (p) => { p.circle(400, 400, 90); p.circle(400, 275, 62); p.circle(400, 190, 42); p.line(345, 138, 455, 138); p.line(370, 160, 370, 138); p.line(430, 160, 430, 138); p.dot(384, 182, 4); p.dot(416, 182, 4); p.poly([[400, 196], [425, 210], [400, 220]], 4, '#2b2b2b', true); },
  火柴人: (p) => { p.circle(400, 200, 45); p.line(400, 245, 400, 360); p.line(400, 275, 330, 320); p.line(400, 275, 470, 320); p.line(400, 360, 350, 450); p.line(400, 360, 450, 450); },
  笑脸: (p) => { p.circle(400, 300, 110); p.dot(365, 270, 8); p.dot(435, 270, 8); p.arc(400, 300, 65, Math.PI * 0.15, Math.PI * 0.85); },
  火箭: (p) => { p.poly([[400, 160], [455, 300], [455, 380], [345, 380], [345, 300]], 7, '#2b2b2b', true); p.poly([[345, 330], [290, 400], [345, 400]], 6, '#2b2b2b', true); p.poly([[455, 330], [510, 400], [455, 400]], 6, '#2b2b2b', true); p.circle(400, 270, 28); p.poly([[370, 400], [400, 470], [430, 400]], 5); },
  飞机: (p) => { p.poly([[240, 320], [520, 320], [580, 340], [520, 360], [240, 360]], 6, '#2b2b2b', true); p.poly([[380, 320], [430, 210], [460, 210], [450, 320]], 6, '#2b2b2b', true); p.poly([[360, 360], [400, 440], [430, 440], [400, 360]], 6, '#2b2b2b', true); },
  足球: (p) => { p.circle(400, 310, 120); const pts = []; for (let i = 0; i < 5; i += 1) { const a = -Math.PI / 2 + (i / 5) * Math.PI * 2; pts.push([400 + Math.cos(a) * 45, 310 + Math.sin(a) * 45]); } p.poly(pts, 6, '#2b2b2b', true); },
  篮球: (p) => { p.circle(400, 310, 120); p.arc(400, 310, 120, -Math.PI / 2, Math.PI / 2, 4, '#2b2b2b', 20); p.line(280, 310, 520, 310); p.arc(400, 310, 120, Math.PI / 2, Math.PI * 1.5, 4, '#2b2b2b', 20); },
  吉他: (p) => { p.circle(360, 360, 85); p.circle(360, 300, 55); p.line(400, 270, 520, 160); p.line(415, 300, 535, 190); p.circle(365, 320, 22); },
};

function doodleFor(word) {
  const fn = DOODLES[word];
  if (!fn) return null;
  const p = pen();
  fn(p);
  return p.segs;
}

function buildOptions(word, n = 5) {
  const opts = [word];
  let guard = 0;
  while (opts.length < n && guard < 400) {
    guard += 1;
    const w = pick(WORDS);
    if (!opts.includes(w)) opts.push(w);
  }
  for (let i = opts.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [opts[i], opts[j]] = [opts[j], opts[i]];
  }
  return opts;
}

const normWord = (s) => String(s).toLowerCase().replace(/[\s，。！？、,.!?~～…—\-_/\\'"“”‘’()（）[\]【】]+/g, '');

const ROUND_MS = Number(process.env.DRAW_ROUND_MS ?? 60_000);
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

function addBot(room) {
  room.withBot = true;
  room.players.set(BOT_ID, { id: BOT_ID, name: BOT_NAME, score: 0, ws: null, online: true, isBot: true });
}

function removeBot(room) {
  room.withBot = false;
  room.players.delete(BOT_ID);
}

function createRoom({ groupKey = '', seedWord = '', withBot = true } = {}) {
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
  room.withBot = withBot !== false;
  if (room.withBot) addBot(room);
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
    cat: room.phase === 'picking' ? '' : room.cat || '',
    withBot: Boolean(room.withBot),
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

// —— 出题：在线生成词库（智谱 glm-4-flash），每词带类型；带缓存与离线兜底 ——
const WORD_KEY_FILE = process.env.DRAW_KEY_FILE ?? '/opt/nimuqdock/vision-api-key.txt';
const WORD_AI = {
  baseUrl: process.env.DRAW_AI_BASE ?? 'https://open.bigmodel.cn/api/paas/v4',
  model: process.env.DRAW_AI_MODEL ?? 'glm-4-flash',
};
const WORD_CACHE_FILE = path.join(HERE, 'words-cache.json');
const WORD_TTL_MS = 30 * 60_000;
const CATS = ['成语', '风景', '物品', '行为', '动物', '食物', '运动', '自然现象', '人物', '交通工具', '建筑', '植物'];
let wordCache = { at: 0, items: [] };
let wordInflight = null;

const DOODLE_CATS = {
  太阳: '自然现象', 月亮: '自然现象', 星星: '自然现象', 云: '自然现象', 山: '风景', 彩虹: '自然现象',
  雪人: '人物', 树: '植物', 花: '植物', 猫: '动物', 鱼: '动物', 鸟: '动物',
  房子: '建筑', 汽车: '交通工具', 船: '交通工具', 火箭: '交通工具', 飞机: '交通工具',
  雨伞: '物品', 气球: '物品', 杯子: '物品', 书: '物品', 铅笔: '物品', 眼镜: '物品',
  帽子: '物品', 钥匙: '物品', 钟: '物品', 手机: '物品', 灯泡: '物品', 吉他: '物品',
  蛋糕: '食物', 苹果: '食物', 香蕉: '食物', 西瓜: '食物', 冰淇淋: '食物',
  火柴人: '人物', 笑脸: '人物', 足球: '运动', 篮球: '运动',
};

function normItem(o) {
  if (typeof o === 'string') return { w: o, c: '常见东西' };
  const w = String(o?.w ?? o?.word ?? '').trim();
  const c = String(o?.c ?? o?.cat ?? o?.type ?? '').trim() || '常见东西';
  return w ? { w, c } : null;
}

function loadWordCache() {
  try {
    const j = JSON.parse(fs.readFileSync(WORD_CACHE_FILE, 'utf8'));
    if (Array.isArray(j.items) && j.items.length) {
      wordCache = { at: Number(j.at) || 0, items: j.items.map(normItem).filter(Boolean) };
    }
  } catch {}
}

function saveWordCache() {
  try {
    fs.writeFileSync(WORD_CACHE_FILE, JSON.stringify({ at: wordCache.at, items: wordCache.items }));
  } catch {}
}

async function fetchAiWords(count = 12) {
  const key = fs.readFileSync(WORD_KEY_FILE, 'utf8').trim();
  const cat = pick(CATS);
  const prompt = `请给 ${count} 个你画我猜的题目词，其中一半左右属于「${cat}」。
每个词要：2~4 个汉字、是具体的名词或动作、画得出来、生活里常见、互不重复。
每个词再配一个类型，类型只能从这些里选：${CATS.join('、')}。注意：类型名本身不能当作词。
返回 JSON，键是 words，值是对象数组，每个对象有 w（词）和 c（类型）。
示例格式：{"words":[{"w":"某词","c":"某类型"}]}`;
  const r = await fetch(`${WORD_AI.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: WORD_AI.model,
      messages: [
        { role: 'system', content: '你是出题人，只输出严格 JSON，不要多余的话。' },
        { role: 'user', content: prompt },
      ],
      temperature: 0.9,
      max_tokens: 500,
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error(`ai http ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const j = await r.json();
  const txt = String(j?.choices?.[0]?.message?.content ?? '');
  const m = txt.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('ai 返回没有 JSON');
  const obj = JSON.parse(m[0]);
  const list = Array.isArray(obj.words) ? obj.words : [];
  const clean = list
    .map(normItem)
    .filter((o) => o && o.w.length >= 2 && o.w.length <= 5)
    .filter((o) => !CATS.includes(o.w) && !CATS.includes(o.w.replace(/类$/, '')))
    .map((o) => ({ w: o.w, c: CATS.includes(o.c) ? o.c : '常见东西' }));
  const uniq = [];
  for (const it of clean) if (!uniq.some((u) => u.w === it.w)) uniq.push(it);
  if (uniq.length < Math.min(6, count)) throw new Error(`ai 出的词太少（${uniq.length}）`);
  return uniq;
}

async function ensureWords(force = false) {
  const fresh = Date.now() - wordCache.at < WORD_TTL_MS;
  if (!force && fresh && wordCache.items.length >= 8) return wordCache.items;
  if (wordInflight) return wordInflight;
  wordInflight = (async () => {
    try {
      const got = await fetchAiWords(12);
      const seen = new Set();
      const merged = [];
      for (const it of [...got, ...wordCache.items]) {
        if (!it || seen.has(it.w)) continue;
        seen.add(it.w);
        merged.push(it);
        if (merged.length >= 240) break;
      }
      wordCache = { at: Date.now(), items: merged };
      saveWordCache();
      console.log(`[draw] 在线出题：新来 ${got.length} 个词，词库共 ${merged.length} 个（例：${got.slice(0, 5).map((o) => `${o.w}/${o.c}`).join('，')}）`);
      return wordCache.items;
    } catch (e) {
      console.log('[draw] 在线出题失败，用本地词库兜底：', e?.message ?? e);
      wordCache.at = Date.now() - WORD_TTL_MS + 60_000; // 1 分钟后再试
      return wordCache.items;
    } finally {
      wordInflight = null;
    }
  })();
  return wordInflight;
}

async function drawWords(n = 5) {
  const items = await ensureWords();
  const pool = items.length >= n ? items : [...items, ...WORDS.map((w) => ({ w, c: '常见东西' }))];
  const out = [];
  let guard = 0;
  while (out.length < n && guard < 200) {
    guard += 1;
    const it = pick(pool);
    if (it && !out.some((o) => o.w === it.w)) out.push(it);
  }
  return out;
}

function pickDrawable(n = 5) {
  const keys = Object.keys(DOODLES);
  const out = [];
  let guard = 0;
  while (out.length < n && guard < 300) {
    guard += 1;
    const w = pick(keys);
    if (!out.some((o) => o.w === w)) out.push({ w, c: DOODLE_CATS[w] ?? '常见东西' });
  }
  return out;
}

loadWordCache();
ensureWords().catch(() => {});

async function startRound(room) {
  clearTimeout(room.timer);
  clearTimeout(room.revealTimer);
  clearTimeout(room.botGuessTimer);
  clearTimeout(room.botDrawTimer);
  const humans = [...room.players.values()].filter((p) => p.online && !p.isBot);
  if (!humans.length) {
    room.phase = 'lobby';
    broadcastState(room);
    sys(room, '先进来一个人，我就陪你玩。');
    return;
  }
  room.round += 1;
  room.drawerId = nextDrawer(room) || humans[0].id;
  const drawer = room.players.get(room.drawerId);
  const botDraws = Boolean(drawer?.isBot);
  const options = botDraws ? pickDrawable(5) : await drawWords(5);
  room.options = options;
  room.word = '';
  room.cat = '';
  room.botSaid = [];
  room.strokes = [];
  room.phase = 'picking';
  room.endAt = 0;
  broadcast(room, { t: 'clear' });
  broadcastState(room);
  sys(room, `第 ${room.round} 轮：${drawer?.name ?? '?'} 画，其他人准备抢答。`);
  if (botDraws) {
    const o = pick(options);
    room.word = o.w;
    room.cat = o.c;
    beginDrawing(room);
    return;
  }
  if (drawer?.ws && drawer.ws.readyState === 1) {
    drawer.ws.send(JSON.stringify({ t: 'options', round: room.round, words: options }));
  } else {
    // 画手不在线就别卡住：随机定一个词，直接开画
    const o = pick(options);
    room.word = o.w;
    room.cat = o.c;
    beginDrawing(room);
  }
}

function beginDrawing(room) {
  if (!room.word) return;
  room.phase = 'drawing';
  room.endAt = now() + ROUND_MS;
  broadcastState(room);
  const cat = room.cat ? `${room.cat}，` : '';
  sys(room, `开始画了：${cat}${[...room.word].length} 个字，抢答。`);
  room.timer = setTimeout(() => endRound(room, '时间到'), ROUND_MS);
  room.timer.unref?.();
  const drawer = room.players.get(room.drawerId);
  if (drawer?.isBot) botStartDrawing(room);
  else scheduleBotGuess(room);
}

// 画手选词：只有画手本人收到候选，选一个再开画
function chooseWord(room, player, word) {
  if (room.phase !== 'picking') return false;
  if (player.id !== room.drawerId) return false;
  const w = String(word ?? '').trim();
  const hit = (room.options ?? []).find((o) => o.w === w);
  if (!hit) return false;
  room.word = hit.w;
  room.cat = hit.c;
  beginDrawing(room);
  return true;
}

// 机器人画手：把笔画一段段发出去，看起来像在画
function botStartDrawing(room) {
  const segs = doodleFor(room.word);
  if (!segs || !segs.length) return;
  const round = room.round;
  let i = 0;
  const tick = () => {
    if (!rooms.has(room.code)) return;
    if (room.phase !== 'drawing' || room.round !== round) return;
    const seg = segs[i];
    i += 1;
    if (seg) {
      room.strokes.push(seg);
      broadcast(room, { t: 'stroke', seg });
    }
    if (i < segs.length) {
      room.botDrawTimer = setTimeout(tick, 90);
      room.botDrawTimer.unref?.();
    }
  };
  room.botDrawTimer = setTimeout(tick, 600);
  room.botDrawTimer.unref?.();
}

// 机器人猜词：它看不到答案，只能把画板渲染成图片，让识图模型根据画面猜
async function renderCanvasPng(strokes) {
  const stamp = Date.now();
  const tmpIn = path.join(HERE, `canvas-${stamp}.json`);
  const tmpOut = path.join(HERE, `canvas-${stamp}.png`);
  fs.writeFileSync(tmpIn, JSON.stringify(strokes.slice(-6000)));
  try {
    await execFileAsync(PY, [path.join(HERE, 'render.py'), tmpIn, tmpOut], { timeout: 20000 });
    return fs.readFileSync(tmpOut);
  } finally {
    try { fs.unlinkSync(tmpIn); } catch {}
    try { fs.unlinkSync(tmpOut); } catch {}
  }
}

async function visionGuess({ png, cat, len, avoid }) {
  const key = fs.readFileSync(VISION.keyFile, 'utf8').trim();
  const hint = [
    `类型是「${cat || '未知类型'}」`,
    `答案是 ${len} 个字`,
    avoid?.length ? `已经猜过这些，别再猜：${avoid.join('、')}` : '',
  ].filter(Boolean).join('；');
  const prompt = `这是「你画我猜」里，别人在画板上画的一幅画，你要看懂它画的是什么。
提示：${hint}。
只输出 JSON：{"guess":"你的答案"}，「你的答案」必须是 2~4 个汉字的具体名词或动作，不要解释、不要标点。`;
  const r = await fetch(`${VISION.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: VISION.model,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image_url', image_url: { url: `data:image/png;base64,${png.toString('base64')}` } },
            { type: 'text', text: prompt },
          ],
        },
      ],
      temperature: 0.5,
      max_tokens: 80,
    }),
    signal: AbortSignal.timeout(VISION.timeoutMs),
  });
  if (!r.ok) throw new Error(`vision http ${r.status}: ${(await r.text()).slice(0, 160)}`);
  const j = await r.json();
  const txt = String(j?.choices?.[0]?.message?.content ?? '');
  const m = txt.match(/\{[\s\S]*\}/);
  let guess = '';
  try {
    guess = String(JSON.parse(m ? m[0] : txt)?.guess ?? '');
  } catch {
    guess = txt;
  }
  guess = guess.replace(/[\s，。,.!！?？「」"']/g, '').slice(0, 6);
  return guess;
}

// 一轮里让机器人看 2 次画：30 秒和 50 秒各一次
function scheduleBotGuess(room) {
  const round = room.round;
  const at = String(process.env.DRAW_GUESS_AT ?? '30000,50000').split(',').map(Number).filter(Boolean);
  for (const delay of at) {
    const timer = setTimeout(() => botTryGuess(room, round).catch((e) => {
      console.log('[draw] 机器人识图失败：', e?.message ?? e);
    }), delay);
    timer.unref?.();
  }
}

async function botTryGuess(room, round) {
  if (!rooms.has(room.code) || room.phase !== 'drawing' || room.round !== round) return;
  const bot = room.players.get(BOT_ID);
  if (!bot || bot.id === room.drawerId) return;
  if (room.strokes.length < 6) return;
  const len = [...room.word].length;
  const png = await renderCanvasPng(room.strokes);
  const guess = await visionGuess({ png, cat: room.cat, len, avoid: room.botSaid ?? [] });
  if (!guess) return;
  if (!rooms.has(room.code) || room.phase !== 'drawing' || room.round !== round) return;
  room.botSaid = [...(room.botSaid ?? []), guess].slice(-4);
  submitGuess(room, bot, guess);
}

function endRound(room, why) {
  if (room.phase !== 'drawing') return;
  clearTimeout(room.timer);
  clearTimeout(room.botDrawTimer);
  clearTimeout(room.botGuessTimer);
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

function submitGuess(room, player, text) {
  const clean = String(text ?? '').trim().slice(0, 40);
  if (!clean) return;
  if (room.phase !== 'drawing') return;
  if (player.id === room.drawerId) {
    broadcast(room, { t: 'chat', from: player.id, name: player.name, text: clean, self: true });
    return;
  }
  const guess = normWord(clean);
  const target = normWord(room.word);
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
    const room = createRoom({ groupKey: String(payload.groupKey ?? ''), seedWord: String(payload.seedWord ?? ''), withBot: payload.withBot !== false });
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
    if (msg.t === 'bot') {
      if (room.phase !== 'lobby') {
        ws.send(JSON.stringify({ t: 'chat', from: '', text: '开局了就别改了，等这局结束再切。' }));
        return;
      }
      const on = Boolean(msg.on);
      if (on && !room.withBot) addBot(room);
      if (!on && room.withBot) removeBot(room);
      sys(room, on ? '小鲸鱼加入游戏，它会画也会猜。' : '小鲸鱼退出，这局纯人类玩。');
      broadcastState(room);
      return;
    }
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
      submitGuess(room, player, msg.text);
      return;
    }
    if (msg.t === 'pick') {
      chooseWord(room, player, msg.word);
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
        } else if (room.phase === 'picking' && player.id === room.drawerId) {
          room.word = pick(room.options ?? WORDS);
          beginDrawing(room);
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
    if (now() - room.createdAt > IDLE_ROOM_MS && ![...room.players.values()].some((p) => p.online && !p.isBot)) {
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
