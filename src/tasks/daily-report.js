// 每日余额播报：每天北京时间 12:00 在指定群发一条 DeepSeek API 余额
// 依赖：node:fs / node:path / fetch（Node 22+ 自带）
import fs from 'node:fs';
import path from 'node:path';
import { chat } from '../lib/model-api.js';

const TZ_OFFSET_MS = 8 * 60 * 60 * 1000; // 北京时间固定 +08:00，无夏令时

const DEFAULTS = {
  enabled: true,
  hour: 12,
  minute: 0,
  jitterSec: 45,
  groupId: 511631229,
  apiUrl: 'https://api.deepseek.com/user/balance',
  keyFile: '/opt/nimuqdock/deepseek-key.txt',
  fallbackCredentials: '/opt/nimuqdock/bridge/.dsh/.credentials.yaml',
  minBalance: 10,
  poorThreshold: 5, // 低于这个数就 @ 群主要饭
  ownerQQ: '',
  timeoutMs: 15000,
  retryMinutes: 10,
  maxTries: 3,
  voice: true, // 只在「要饭」那条（余额见底）时才发语音
  voiceKey: '', // 空则用 group:<groupId>
  consoleUrl: 'http://127.0.0.1:3100',
  tokenFile: '', // 空则按 state/persona/<key>/agent-token 推
  voiceMaxChars: 120,
  voiceStyle: 'openai',
  voiceModel: 'glm-4-flash',
  voiceBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
  voiceApiKeyFile: '/opt/nimuqdock/vision-api-key.txt',
  voiceTemp: 0.9,
};

function shDate(now = new Date()) {
  return new Date(now.getTime() + TZ_OFFSET_MS);
}

function dayKey(now = new Date()) {
  const d = shDate(now);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

function hhmm(now = new Date()) {
  const d = shDate(now);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

// 距离下一个「北京 time hour:minute」还有多少毫秒
function msUntil(hour, minute, now = new Date()) {
  const d = shDate(now);
  const target = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hour, minute, 0, 0);
  let diff = target - d.getTime();
  if (diff <= 0) diff += 24 * 60 * 60 * 1000;
  return diff;
}

function readKey(opts) {
  try {
    const k = fs.readFileSync(opts.keyFile, 'utf8').trim();
    if (k) return k;
  } catch {}
  try {
    const text = fs.readFileSync(opts.fallbackCredentials, 'utf8');
    const m = /DEEPSEEK_API_KEY:\s*(\S+)/.exec(text);
    if (m) return m[1].trim();
  } catch {}
  return '';
}

async function fetchBalance(opts) {
  const key = readKey(opts);
  if (!key) throw new Error('找不到 DeepSeek API key');
  const res = await fetch(opts.apiUrl, {
    headers: { authorization: `Bearer ${key}`, accept: 'application/json' },
    signal: AbortSignal.timeout(opts.timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json();
  const infos = Array.isArray(json?.balance_infos) ? json.balance_infos : [];
  const info = infos.find((i) => i.currency === 'CNY') ?? infos[0] ?? {};
  const num = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };
  const symbol = info.currency === 'USD' ? '$' : '¥';
  return {
    available: json?.is_available !== false,
    symbol,
    total: num(info.total_balance),
    granted: num(info.granted_balance),
    topped: num(info.topped_up_balance),
  };
}

function formatMessage(b, opts, targetQQ) {
  const money = (n) => `${b.symbol}${n.toFixed(2)}`;
  const lines = [
    '【DeepSeek 余额】' + hhmm(),
    `账户余额 ${money(b.total)}（充值 ${b.topped.toFixed(2)} · 赠送 ${b.granted.toFixed(2)}）`,
  ];
  let beg = false;
  if (!b.available || b.total < opts.poorThreshold) {
    beg = Boolean(targetQQ);
    lines.push(beg ? '群主，打钱。别装死。' : '账户见底了 摆烂了');
  } else if (b.total < opts.minBalance) {
    lines.push('就这点余额 差不多得了');
  }
  return { text: lines.join('\n'), beg };
}

// 找群主：显式配置 > 群成员列表里的 owner > 管理员 > config.ownerQQ
async function resolveOwner(bot, opts, log) {
  const fixed = String(opts.ownerQQ ?? '').trim();
  if (fixed) return fixed;
  try {
    const r = await bot.action?.('get_group_member_list', { group_id: String(opts.groupId) });
    const list = Array.isArray(r) ? r : (Array.isArray(r?.data) ? r.data : Array.isArray(r?.value) ? r.value : []);
    const owner = list.find((m) => m?.role === 'owner');
    if (owner?.user_id) return String(owner.user_id);
    const admin = list.find((m) => m?.role === 'admin');
    if (admin?.user_id) {
      log?.('[daily] 没找到群主，改 @ 管理员');
      return String(admin.user_id);
    }
  } catch (e) {
    log?.('[daily] 查询群主失败：' + (e?.message ?? e));
  }
  return '';
}

const VOICE_ANGLES = [
  '阴阳怪气地提醒他钱包该动了',
  '摆烂式自嘲，说自己快饿死了',
  '假装无所谓，其实在催充值',
  '抬杠：这点钱还想让我闭嘴？',
  '威胁罢工：再不打钱我就不说话了',
  '点名群主，损他一句再要饭',
];

function speakLine(b, opts) {
  const n = Math.round(b.total);
  if (!b.available || b.total < opts.poorThreshold) return `群主，余额就剩${n}块了，打钱。`;
  if (b.total < opts.minBalance) return `余额还剩${n}块，差不多得了，赶紧充。`;
  return `余额还有${n}块，暂时还够花。`;
}

// 语音台词交给模型现编，失败/超时才退回模板
async function writeVoiceLine(b, opts, log) {
  const fallback = speakLine(b, opts);
  const angle = VOICE_ANGLES[Math.floor(Math.random() * VOICE_ANGLES.length)];
  const money = `${b.symbol}${b.total.toFixed(2)}`;
  const mood =
    !b.available || b.total < opts.poorThreshold
      ? '余额已经见底，你要开始要饭了，可以喊群主打钱'
      : b.total < opts.minBalance
        ? '余额不多了，你在抱怨、催充值'
        : '余额还够花，你就是随口提一嘴，带点炫耀';
  const system = '你就是群聊里那只嘴毒的小鲸鱼：贴吧老哥腔，短句，阴阳怪气，不解释、不道歉、不卖萌。';
  const prompt = [
    `账户余额：${money}（${mood}）。`,
    `这一轮的语气偏向：${angle}。`,
    '现在你要给群友发一条**语音**台词。要求：不超过 25 个汉字，口语化，像真人说话；',
    '不要表情符号、不要引号、不要括号、不要 emoji、不要换行、不要解释，只输出这一句话本身。',
  ].join('');
  try {
    const raw = await chat({
      cfg: {
        backend: opts.voiceStyle,
        baseUrl: opts.voiceBaseUrl,
        model: opts.voiceModel,
        apiKeyFile: opts.voiceApiKeyFile,
      },
      system,
      prompt,
      temperature: Math.max(0, Math.min(1, Number(opts.voiceTemp) || 0.9)),
      maxTokens: 120,
      timeoutMs: 20000,
    });
    let line = String(raw ?? '')
      .replace(/^[\u0022\u0027\u201c\u201d\u2018\u2019\s]+|[\u0022\u0027\u201c\u201d\u2018\u2019\s]+$/g, '')
      .replace(/[\u000d\u000a]+/g, ' ')
      .replace(/[\u0028\uFF08][^\u0029\uFF09]*[\u0029\uFF09]/g, '')
      .replace(/[*_`#>]/g, '')
      .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
      .trim();
    if (!line || line.length < 4) throw new Error('模型没给出有效台词');
    if (line.length > 40) line = line.slice(0, 40);
    log?.(`[daily] 语音台词（模型）：${line}`);
    return line;
  } catch (e) {
    log?.(`[daily] 语音台词模型失败，用模板兜底：${e?.message ?? e}`);
    return fallback;
  }
}

async function sendVoice(opts, line, log) {
  try {
    const key = String(opts.voiceKey || `group:${opts.groupId}`);
    const tokenFile = opts.tokenFile || `/opt/nimuqdock/bridge/state/persona/${encodeURIComponent(key)}/agent-token`;
    let token = '';
    try {
      token = fs.readFileSync(tokenFile, 'utf8').trim();
    } catch {}
    if (!token) {
      log?.('[daily] 语音跳过：找不到会话令牌');
      return;
    }
    const text = String(line).slice(0, Number(opts.voiceMaxChars) || 120);
    const res = await fetch(`${opts.consoleUrl.replace(/\/+$/, '')}/agent/v1/send_voice`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key, token, text }),
      signal: AbortSignal.timeout(180000),
    });
    const json = await res.json().catch(() => ({}));
    if (json?.reason === 'voice_exhausted') {
      log?.('[daily] 语音额度用完，只发了文字');
      return;
    }
    if (json?.sent?.length) log?.(`[daily] 语音已发送：${json.file ?? ''}`);
    else log?.('[daily] 语音没发出去：' + JSON.stringify(json).slice(0, 120));
  } catch (e) {
    log?.('[daily] 语音失败：' + (e?.message ?? e));
  }
}

export function startDailyReport({ bot, cfg, log, stateDir }) {
  const opts = { ...DEFAULTS, ...(cfg?.social?.dailyReport ?? {}) };
  if (opts.enabled === false) {
    log?.('[daily] 余额播报已关闭');
    return { stop() {} };
  }

  const stateFile = path.join(stateDir ?? '.', 'daily-report.json');
  let timer = null;
  let stopped = false;

  const loadState = () => {
    try {
      return JSON.parse(fs.readFileSync(stateFile, 'utf8')) || {};
    } catch {
      return {};
    }
  };
  const saveState = (s) => {
    try {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      fs.writeFileSync(stateFile, JSON.stringify(s, null, 2));
    } catch (e) {
      log?.('[daily] 状态写入失败：' + (e?.message ?? e));
    }
  };

  async function sendOnce({ catchUp = false } = {}) {
    const day = dayKey();
    let text;
    let beg = false;
    let b = null;
    let targetQQ = '';
    try {
      b = await fetchBalance(opts);
      const needBeg = !b.available || b.total < opts.poorThreshold;
      targetQQ = needBeg ? await resolveOwner(bot, opts, log) : '';
      const msg = formatMessage(b, opts, targetQQ);
      text = msg.text;
      beg = msg.beg;
      if (catchUp) text = text.replace('【DeepSeek 余额】', '【DeepSeek 余额·补发】');
      log?.(`[daily] 余额：${b.symbol}${b.total.toFixed(2)} 可用=${b.available}${beg ? ' 要饭模式' : ''}`);
    } catch (e) {
      text = `【DeepSeek 余额】查询失败：${e?.message ?? e}（${hhmm()} 播报）`;
      log?.('[daily] 查询失败：' + (e?.message ?? e));
    }
    try {
      const r = await bot.sendGroupMessage(
        opts.groupId,
        [{ type: 'text', data: { text } }],
        beg ? { atUserIds: [String(targetQQ)] } : {},
      );
      const mid = Array.isArray(r) ? r[0] : r?.message_id;
      log?.(`[daily] 已发送到群 ${opts.groupId}（message_id=${mid ?? '?'}）`);
      if (!text.includes('查询失败')) {
        if (beg && opts.voice !== false && b) {
          try {
            await sendVoice(opts, await writeVoiceLine(b, opts, log), log);
          } catch (e) {
            log?.('[daily] 语音准备失败：' + (e?.message ?? e));
          }
        }
        const s = loadState();
        s.lastSentDay = day;
        s.lastSentAt = Date.now();
        saveState(s);
        return true;
      }
    } catch (e) {
      log?.('[daily] 发送失败：' + (e?.message ?? e));
    }
    return false;
  }

  async function runWithRetry() {
    for (let i = 0; i < opts.maxTries && !stopped; i += 1) {
      if (await sendOnce()) return;
      if (i < opts.maxTries - 1) await new Promise((r) => { timer = setTimeout(r, opts.retryMinutes * 60 * 1000); });
    }
  }

  function scheduleNext(delayMs) {
    if (stopped) return;
    const jitter = Math.floor(Math.random() * Math.max(0, Number(opts.jitterSec) || 0)) * 1000;
    const wait = Math.max(1000, delayMs + jitter);
    log?.(`[daily] 下次余额播报：${new Date(Date.now() + wait).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}`);
    timer = setTimeout(async () => {
      timer = null;
      await runWithRetry();
      scheduleNext(msUntil(opts.hour, opts.minute));
    }, wait);
  }

  // 启动补发：今天已过播报时间、且当天还没发过
  const state = loadState();
  const today = dayKey();
  const d = shDate();
  const passed = d.getUTCHours() * 60 + d.getUTCMinutes() >= opts.hour * 60 + opts.minute;
  if (passed && state.lastSentDay !== today) {
    log?.('[daily] 今天还没播报过，30 秒后补发');
    timer = setTimeout(async () => {
      timer = null;
      await sendOnce({ catchUp: true });
      scheduleNext(msUntil(opts.hour, opts.minute));
    }, 30000);
  } else {
    scheduleNext(msUntil(opts.hour, opts.minute));
  }

  return {
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
    sendNow: () => sendOnce({ catchUp: true }),
  };
}
