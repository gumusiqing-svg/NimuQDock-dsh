#!/usr/bin/env node
// NimuQDock-dsh 日常启动（双击 start.bat 调用）。install.mjs 只下载组件，本脚本负责真正跑起来：
//   1. 首次运行：填写「管理员QQ + 机器人QQ」→ 自动写 config.json
//   2. 安装 DSH 预设/插件（到本目录 .dsh）
//   3. 启动 DSH（便携版，本目录 node_modules；本机在跑且含识图则复用）
//   4. 等待/注入 SnowLuma 协议端
//   5. 启动桥接 → 浏览器自动打开 Web 控制台
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import os from 'node:os';
import readline from 'node:readline';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DSH_VERSION, installDshPortable as installDshCore } from './src/dsh-install.js';
import { createDshAuth } from './src/transport/dsh-auth.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url)); // start.mjs 位于项目根目录
// DSH 数据/预设放本目录：卸载时删目录即彻底卸载；DSH 从 .dsh/workdir 启动（不把项目根当 cwd）
const DSH_HOME = path.join(ROOT, '.dsh');
const DSH_WORKDIR = path.join(DSH_HOME, 'workdir');
// DSH 便携安装在独立前缀（不动项目自身的 node_modules，避免 npm reconciliation 污染既有依赖）
const DSH_PREFIX = path.join(ROOT, 'dsh-app');
const DSH_BIN = path.join(DSH_PREFIX, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
const divider = () => console.log('─'.repeat(52));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
// 转义：PS 单引号字符串内、以及 Start-Process -ArgumentList 里需要手动加双引号的路径
const esc = (s) => String(s).replace(/'/g, "''");
const dq = (s) => '"' + String(s ?? '').replace(/"/g, '') + '"';

/** 便携安装 DSH 到独立前缀 dsh-app/（start 自举用；卸载时随目录一起删）。
 * 具体安装策略（pnpm + 钉死 hmr 版本）见 src/dsh-install.js。 */
function installDshPortable() {
  return installDshCore({ root: ROOT, prefix: DSH_PREFIX, binPath: DSH_BIN, version: DSH_VERSION });
}

function ask(label, { digits = true, def = '' } = {}) {
  return new Promise((resolve) => {
    const suffix = def ? `（直接回车=${def}）` : '';
    rl.question(`  ${label}${suffix}：`, (ans) => {
      let v = String(ans ?? '').trim();
      if (!v && def) v = def;
      if (digits && v && !/^\d{5,12}$/.test(v)) {
        console.log('  ⚠️ QQ 号应为 5~12 位数字，请重试。');
        return resolve(ask(label, { digits, def }));
      }
      resolve(v);
    });
  });
}

function probePort(port, host = '127.0.0.1', timeoutMs = 1500) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (ok) => { try { socket.destroy(); } catch {} resolve(ok); };
    socket.setTimeout(timeoutMs);
    socket.on('connect', () => done(true));
    socket.on('timeout', () => done(false));
    socket.on('error', () => done(false));
  });
}

function checkNode() {
  const major = Number(process.version.slice(1).split('.')[0]);
  if (major < 22) {
    console.log(`❌ Node.js 版本过低：${process.version}（需要 ≥ 22.13）`);
    return false;
  }
  console.log(`✅ Node.js ${process.version}`);
  return true;
}

/** 首次运行生成/更新 config.json（ownerQQ=管理员，allow.private=[管理员]）。 */
async function ensureConfig() {
  const cfg = path.join(ROOT, 'config.json');
  let existing = null;
  if (fs.existsSync(cfg)) {
    try { existing = JSON.parse(fs.readFileSync(cfg, 'utf8')); } catch {}
  }
  const hasOwner = Boolean(existing?.ownerQQ);
  let admin = existing?.ownerQQ || '';
  if (!hasOwner) {
    console.log('\n  首次使用，请填写管理员 QQ 号：');
    admin = await ask('你的QQ号（管理员/你自己）');
  }
  if (!admin) { console.log('⚠️ 未填管理员QQ号（可稍后编辑 config.json 的 ownerQQ）。'); }

  let base;
  try {
    base = existing ?? JSON.parse(fs.readFileSync(path.join(ROOT, 'config.example.json'), 'utf8'));
  } catch {
    base = {};
  }
  if (admin) {
    base.ownerQQ = admin;
    base.allow = base.allow ?? {};
    base.allow.private = [admin];
    base.allow.groups = base.allow.groups ?? [];
    base.allowAllWhenEmpty = false;
  }
  base.protocol = 'snowluma';
  const legacy = base.napcat ?? {};
  base.onebot = {
    wsUrl: base.onebot?.wsUrl || legacy.wsUrl || 'ws://127.0.0.1:3001',
    httpUrl: base.onebot?.httpUrl || legacy.httpUrl || 'http://127.0.0.1:3000',
    accessToken: base.onebot?.accessToken ?? legacy.accessToken ?? '',
  };
  delete base.napcat;
  base.console = base.console ?? {};
  base.console.autoOpen = process.platform === 'win32';
  try {
    fs.writeFileSync(cfg, JSON.stringify(base, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    if (process.platform !== 'win32') fs.chmodSync(cfg, 0o600);
    if (admin) console.log(`✅ 已写入 config.json（ownerQQ=${admin}，允许私聊=仅管理员）`);
  } catch (error) {
    console.log(`❌ 写入 config.json 失败：${error?.message ?? error}`);
  }
  return { admin };
}

/** 运行 setup-dsh.mjs：把 qq 预设/插件装到指定 DSH_HOME（复用本机 DSH 用 ~/.dsh，便携用本目录 .dsh）。 */
function runSetupDsh(dshHome) {
  const setupDsh = path.join(ROOT, 'scripts', 'setup-dsh.mjs');
  if (!fs.existsSync(setupDsh)) {
    console.log('⚠️ 未找到 scripts/setup-dsh.mjs（预设/插件安装跳过）');
    return;
  }
  console.log('⏳ 正在安装 DSH 预设/插件…');
  fs.mkdirSync(dshHome, { recursive: true });
  const r = spawnSync(process.execPath, [setupDsh], { cwd: ROOT, encoding: 'utf8', shell: process.platform === 'win32', timeout: 180000, env: { ...process.env, DSH_HOME: dshHome } });
  if (r.status === 0) {
    console.log('✅ 预设/插件已安装');
  } else {
    console.log(`⚠️ setup-dsh 异常退出（码 ${r.status}）——不影响启动，可稍后手动运行：node scripts/setup-dsh.mjs`);
    const tail = `${r.stdout || ''}${r.stderr || ''}`.trim().slice(-800);
    if (tail) console.log(`   输出片段：${tail}`);
  }
}

/** 把 config.json 的 dsh.baseUrl 更新为实际使用的 DSH 地址（3080 复用 / 3081 便携）。 */
function patchDshBaseUrl(baseUrl) {
  try {
    const cfg = path.join(ROOT, 'config.json');
    if (!fs.existsSync(cfg)) return;
    const obj = JSON.parse(fs.readFileSync(cfg, 'utf8'));
    obj.dsh = obj.dsh ?? {};
    obj.dsh.baseUrl = baseUrl;
    fs.writeFileSync(cfg, JSON.stringify(obj, null, 2) + '\n', 'utf8');
    console.log(`✅ config.json dsh.baseUrl = ${baseUrl}`);
  } catch (error) {
    console.log(`⚠️ 更新 dsh.baseUrl 失败：${error?.message ?? error}`);
  }
}

/**
 * 便携 DSH 是全新的、没有 API key。这里检测 dshHome 的 .credentials.yaml 是否已配 DEEPSEEK_API_KEY，
 * 没有就提示用户输入并写入（provider/model 由桥接 config.json 传入，DSH 只需这把 key）。
 */
async function ensureApiKey(dshHome) {
  const credFile = path.join(dshHome, '.credentials.yaml');
  try {
    if (fs.existsSync(credFile)) {
      const t = fs.readFileSync(credFile, 'utf8');
      if (/DEEPSEEK_API_KEY\s*:\s*\S+/.test(t)) return; // 已配置
    }
  } catch {}
  console.log('\n  便携版 DeepSeek Harness 需要你的 API Key：');
  const key = await ask('③ 你的 DeepSeek API Key（sk-...，到 platform.deepseek.com 获取）', { digits: false });
  if (!key) {
    console.log('⚠️ 未填 API Key，机器人将无法生成回复（可稍后到 DSH 网页 http://127.0.0.1:3080 里配置）');
    return;
  }
  try {
    fs.mkdirSync(dshHome, { recursive: true });
    fs.writeFileSync(credFile, `version: 1\nrefs:\n  DEEPSEEK_API_KEY: ${key}\n`, { encoding: 'utf8', mode: 0o600 });
    if (process.platform !== 'win32') fs.chmodSync(credFile, 0o600);
    console.log('✅ 已写入 DeepSeek API Key');
  } catch (error) {
    console.log(`⚠️ 写入 API Key 失败：${error?.message ?? error}`);
  }
}

/** 探测本机 DSH 能否被本项目复用。
 * 判据是「能力」而不是版本号：session.list 能正常返回，说明 API 形状与鉴权都对；
 * 再看模型目录里有没有识图模型。新版 DSH 的 /api 要求浏览器会话 cookie，
 * 这里用 ~/.dsh 里持久化的 secret 自签 cookie；老版本（0.1.1）不需要 cookie 也能过。
 * 探测地址优先取 config.json 的 dsh.baseUrl（用户可能改过端口），默认 3080。 */
async function probeLocalDsh() {
  let baseUrl = 'http://127.0.0.1:3080';
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
    if (typeof saved?.dsh?.baseUrl === 'string' && saved.dsh.baseUrl) baseUrl = saved.dsh.baseUrl;
  } catch {}
  const auth = createDshAuth({ baseUrl, home: path.join(os.homedir(), '.dsh') });
  const cookie = auth.cookieHeader();
  const call = async (method, args) => {
    const res = await fetch(`${baseUrl}/api/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      body: JSON.stringify({
        type: 'client-request',
        rpcId: `start-${method}-${Date.now()}`,
        method,
        // 0.2 要求 payload.args；0.1 直接吃 payload 字段（多一层 args 也无害，0.1 端点多忽略未知键）
        payload: args === undefined ? {} : { args },
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return { ok: false, status: res.status };
    const json = await res.json().catch(() => null);
    return { ok: json?.result?.ok === true, status: res.status, value: json?.result?.value };
  };
  // 先按 0.2 探测（session/modelCatalog 是 0.2 独有端点），再退回 0.1 的 session.list
  let modern = null;
  try {
    modern = await call('session/modelCatalog', {});
  } catch {}
  if (modern?.ok) {
    let hasVision = false;
    for (const g of (modern.value?.groups ?? [])) {
      for (const m of (g?.models ?? [])) {
        if (`${m?.id ?? ''} ${m?.name ?? ''}`.toLowerCase().includes('vision')) { hasVision = true; break; }
      }
      if (hasVision) break;
    }
    return { usable: true, protocol: '0.2', hasVision, models: modern.value?.groups ?? [] };
  }
  let sessions;
  try {
    sessions = await call('session.list');
  } catch (error) {
    return { usable: false, hasVision: false, reason: `连不上：${error?.message ?? error}` };
  }
  if (!sessions.ok) {
    const hint = sessions.status === 401 ? '（需要鉴权，且本地拿不到可用的 cookie）' : '';
    return { usable: false, hasVision: false, reason: `session.list 返回 HTTP ${sessions.status}${hint}` };
  }
  let hasVision = false;
  try {
    const models = await call('llm.models');
    for (const g of (models?.value?.groups ?? [])) {
      for (const m of (g?.models ?? [])) {
        if (`${m?.id ?? ''} ${m?.name ?? ''}`.toLowerCase().includes('vision')) { hasVision = true; break; }
      }
      if (hasVision) break;
    }
  } catch {}
  return { usable: true, hasVision };
}

/** 启动本目录便携 DSH 到指定端口，返回 baseUrl。 */
async function launchPortableDsh(port) {
  const baseUrl = `http://127.0.0.1:${port}`;
  if (!fs.existsSync(DSH_BIN)) {
    // start 自举：没装便携 DSH 就自动下载（不再要求先跑 install.bat）
    console.log('⏳ 尚未安装 DeepSeek Harness，正在自动下载安装…');
    if (!installDshPortable()) {
      console.log('❌ 自动安装失败。可稍后重试，或手动运行 install.bat。');
      return { reused: false, dshHome: DSH_HOME, baseUrl, fatal: true };
    }
  }
  // 必须**在首次启动前**铺好 profile（web bundles）并重新启用 hmr：
  // DSH 初始化 profile 时遇到已存在的 package.json 不会补写 bundles，
  // 而 dsh-web-app 又把 hmr 禁用了 → 不处理就会启动失败（"requires the Cordis HMR service"）。
  runSetupDsh(DSH_HOME);
  // 便携 DSH 是全新的、没有 API key——在启动前先确保 .credentials.yaml 已配 DEEPSEEK_API_KEY
  await ensureApiKey(DSH_HOME);
  console.log(`⏳ 正在启动 DeepSeek Harness（本目录便携版，端口 ${port}）…`);
  try {
    fs.mkdirSync(DSH_WORKDIR, { recursive: true });
    // -ArgumentList 传单字符串并手动给路径加双引号：@(数组) 形式遇到含空格路径会被拆参
    const child = process.platform === 'win32'
      ? spawn('powershell', ['-NoProfile', '-Command', `$env:DSH_HOME='${esc(DSH_HOME)}'; Start-Process -FilePath '${esc(process.execPath)}' -ArgumentList '${dq(DSH_BIN)} web --port ${port} --host 127.0.0.1 --no-open' -WorkingDirectory '${esc(DSH_WORKDIR)}'`], { detached: true, stdio: 'ignore' })
      : spawn(process.execPath, [DSH_BIN, 'web', '--port', String(port), '--host', '127.0.0.1', '--no-open'], { cwd: DSH_WORKDIR, env: { ...process.env, DSH_HOME }, detached: true, stdio: 'ignore' });
    child.on('error', (err) => console.log(`❌ 启动 DSH 失败：${err?.message ?? err}`));
    child.unref();
  } catch (error) {
    console.log(`❌ 启动 DSH 失败：${error?.message ?? error}`);
    return { reused: false, dshHome: DSH_HOME, baseUrl, fatal: true };
  }
  const deadline = Date.now() + 300000;
  while (Date.now() < deadline) {
    if (await probePort(port)) { console.log(`✅ DeepSeek Harness 已启动（${baseUrl}）`); break; }
    await sleep(3000);
  }
  return { reused: false, dshHome: DSH_HOME, baseUrl };
}

/** 决定用哪个 DSH：3080 在跑且 API 可用→复用；否则用便携版（3080 被占则起 3081）。
 *  返回 { reused, dshHome, baseUrl }。 */
/** config.json 里保存的 DSH 地址（用户可能改过端口），默认 3080。 */
function savedDshBaseUrl() {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
    if (typeof cfg?.dsh?.baseUrl === 'string' && cfg.dsh.baseUrl) return cfg.dsh.baseUrl.replace(/\/+$/, '');
  } catch {}
  return 'http://127.0.0.1:3080';
}

async function ensureDsh() {
  const baseUrl = savedDshBaseUrl();
  const port = Number(new URL(baseUrl).port) || 3080;
  if (await probePort(port)) {
    const info = await probeLocalDsh();
    if (info.usable) {
      console.log(`✅ 复用本机 DeepSeek Harness（${baseUrl}${info.hasVision ? '，含识图' : '，⚠️ 无识图模型'}）`);
      return { reused: true, dshHome: path.join(os.homedir(), '.dsh'), baseUrl };
    }
    console.log(`⚠️ 本机 ${baseUrl} 的 DSH 无法复用（${info.reason}）`);
    console.log('   → 改用本目录便携版在 3081 另起一份（不会动你现有的 DSH）');
    return await launchPortableDsh(3081);
  }
  return await launchPortableDsh(port);
}

async function ensureProtocol() {
  const cfgPath = path.join(ROOT, 'config.json');
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')); } catch {}
  const wsPort = Number(new URL(cfg.onebot?.wsUrl ?? 'ws://127.0.0.1:3001').port) || 3001;

  console.log('  协议端：SnowLuma（需本机已装 SnowLuma，并已让 QQ 登录机器人号）');
  if (await probePort(wsPort)) {
    console.log(`  ✅ SnowLuma 已在 ${wsPort} 监听`);
    return;
  }

  if (process.platform === 'win32') {
    const webui = path.join(ROOT, 'snowluma-webui.cmd');
    const inject = path.join(ROOT, 'snowluma-inject.ps1');
    if (!fs.existsSync(webui)) {
      console.log('  ⚠️ 缺少 snowluma-webui.cmd（WebUI 凭据），无法自动注入。');
      console.log('     复制 snowluma-webui.cmd.example 为 snowluma-webui.cmd 并填入账号密码，或手动启动 SnowLuma。');
    } else if (fs.existsSync(inject)) {
      console.log('  → 尝试注入 SnowLuma（让 QQ 加载协议端）…');
      const injected = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', inject], { stdio: 'inherit', cwd: ROOT });
      if (injected.status !== 0) console.log('  ⚠️ 注入失败，请检查 SnowLuma 与 QQ 的状态。');
    }
  } else {
    console.log('  Linux 请先启动 SnowLuma 并完成 QQ 登录；桥接只等待 OneBot 端口。');
  }

  let ready = false;
  for (let i = 0; i < 24; i++) {
    if (await probePort(wsPort)) { ready = true; break; }
    await sleep(5000);
  }
  if (ready) {
    console.log('  ✅ SnowLuma 已上线');
  } else {
    console.log(`  ⚠️ ${wsPort} 还没起来；桥接会照常启动并持续重连。请检查 SnowLuma 是否运行、QQ 是否登录。`);
  }
}

async function startBridge(dshHome) {
  const mainJs = path.join(ROOT, 'src', 'main.js');
  if (process.platform !== 'win32') {
    console.log('⏳ 正在启动桥接…');
    const child = spawn(process.execPath, [mainJs], { cwd: ROOT, env: { ...process.env, DSH_HOME: dshHome ?? DSH_HOME }, detached: true, stdio: 'ignore' });
    try {
      await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
    } catch (error) {
      console.log(`❌ 启动桥接失败：${error?.message ?? error}`);
      return false;
    }
    child.unref();
    return true;
  }
  // 检测本项目桥接：必须同时命中 src/main.js 与本目录（防止误判别的项目）
  const r = spawnSync('powershell', ['-NoProfile', '-Command',
    `Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'src[\\\\/]main\\.js' -and $_.CommandLine -like '*${esc(ROOT)}*' } | Select-Object -First 1 -ExpandProperty ProcessId`], { encoding: 'utf8' });
  if (r.status === 0 && r.stdout && String(r.stdout).trim()) {
    console.log('✅ 桥接已在运行（跳过启动）');
    return true;
  }
  console.log('⏳ 正在启动桥接（浏览器将自动打开 Web 控制台）…');
  try {
    // -ArgumentList 传单字符串并给路径加双引号，避免含空格/中文路径被拆参
    // 同时把 DSH_HOME 传给桥接：新版 DSH 的 /api 鉴权要用该目录下持久化的 secret 自签 cookie
    const psCmd = `$env:DSH_HOME='${esc(dshHome ?? DSH_HOME)}'; Start-Process -FilePath '${esc(process.execPath)}' -ArgumentList '${dq(mainJs)}' -WorkingDirectory '${esc(ROOT)}'`;
    const child = spawn('powershell', ['-NoProfile', '-Command', psCmd], { detached: true, stdio: 'ignore' });
    child.on('error', (err) => console.log(`❌ 启动桥接失败：${err?.message ?? err}`));
    child.unref();
  } catch (error) {
    console.log(`❌ 启动桥接失败：${error?.message ?? error}`);
    return false;
  }
  console.log('✅ 已启动桥接');
  return true;
}


/** 判断模型服务是否在线。 */
async function judgeHealthy(url) {
  try {
    const res = await fetch(`${url}/health`, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    try {
      const res = await fetch(`${url}/v1/models`, { signal: AbortSignal.timeout(1500) });
      return res.ok;
    } catch {
      return false;
    }
  }
}

/** 等待模型服务起来。 */
async function waitJudge(url, ms = 30000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await judgeHealthy(url)) return true;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

/** models/ 目录下挑一个 .gguf：多个时选最大的（通常参数更多、判断更准）。 */
function findFirstGguf(dir) {
  try {
    const hits = fs.readdirSync(dir)
      .filter((f) => f.toLowerCase().endsWith('.gguf'))
      .map((f) => ({ f, size: fs.statSync(path.join(dir, f)).size }))
      .sort((a, b) => b.size - a.size);
    return hits.length ? path.join(dir, hits[0].f) : null;
  } catch {
    return null;
  }
}

/** 找 llama-server：项目内置 llama/ → 环境变量 LLAMA_SERVER → PATH。 */
function findLlamaServer() {
  const bundled = path.join(ROOT, 'llama', process.platform === 'win32' ? 'llama-server.exe' : 'llama-server');
  if (fs.existsSync(bundled)) return bundled;
  if (process.env.LLAMA_SERVER && fs.existsSync(process.env.LLAMA_SERVER)) return process.env.LLAMA_SERVER;
  const which = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['llama-server'], { encoding: 'utf8' });
  if (which.status === 0 && which.stdout) return which.stdout.split(/\r?\n/)[0].trim();
  return null;
}

/** 接话判断：有本地模型就拉起 llama-server，否则保持规则模式（不影响使用）。 */
async function ensureJudgeModel() {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8')); } catch {}
  const judged = cfg.judge ?? {};
  if (String(judged.enabled ?? 'auto') === 'off') {
    console.log('ℹ️ 接话判断：已禁用 → 规则模式');
    return;
  }
  const url = String(judged.url ?? 'http://127.0.0.1:8080').replace(/\/+$/, '');
  if (await judgeHealthy(url)) {
    console.log('✅ 接话判断：本地模型服务已在运行');
    return;
  }
  // modelPath 允许写相对路径（相对项目根），便于发行包配置
  const configuredModel = judged.modelPath
    ? (path.isAbsolute(judged.modelPath) ? judged.modelPath : path.join(ROOT, judged.modelPath))
    : '';
  const model = (configuredModel && fs.existsSync(configuredModel))
    ? configuredModel
    : findFirstGguf(path.join(ROOT, 'models'));
  const server = (judged.llamaServer && fs.existsSync(judged.llamaServer))
    ? judged.llamaServer
    : findLlamaServer();
  if (!model || !server) {
    console.log('ℹ️ 接话判断：规则模式（未找到本地模型/llama-server，可选安装，不影响使用）');
    return;
  }
  const port = Number(new URL(url).port) || 8080;
  console.log(`⏳ 启动本地判断模型：${path.basename(model)} …`);
  try {
    const child = spawn(server, ['-m', model, '-c', '2048', '-ngl', '99', '--jinja', '--host', '127.0.0.1', '--port', String(port)], {
      cwd: ROOT, detached: true, stdio: 'ignore',
    });
    child.unref();
  } catch (error) {
    console.log(`⚠️ 启动模型失败：${error?.message ?? error} → 规则模式`);
    return;
  }
  const ok = await waitJudge(url, 30000);
  console.log(ok ? '✅ 接话判断：本地模型已就绪（约 40~80ms/条）' : '⚠️ 模型启动超时 → 本次先用规则判断');
}

async function main() {
  divider();
  console.log('  🔌 NimuQDock-dsh · 启动');
  divider();

  console.log('\n[1/7] 检查 Node.js …');
  if (!checkNode()) { rl.close(); return; }

  console.log('\n[2/7] 配置 …');
  await ensureConfig();

  console.log('\n[3/7] DeepSeek Harness …');
  const { dshHome, baseUrl, fatal } = await ensureDsh();
  if (fatal) {
    console.log('\n❌ DeepSeek Harness 安装失败，已停止后续步骤。请检查网络后重试，或手动运行 install.bat。');
    rl.close();
    return;
  }
  patchDshBaseUrl(baseUrl);

  console.log('\n[4/7] 安装预设 …');
  runSetupDsh(dshHome);

  console.log('\n[5/7] 判断模型（可选）…');
  await ensureJudgeModel();

  console.log('\n[6/7] 协议端 + 机器人上线 …');
  await ensureProtocol();

  console.log('\n[7/7] 启动桥接 …');
  await startBridge(dshHome);

  console.log('\n✅ 完成！');
  console.log('  · Web 控制台: http://127.0.0.1:3100');
  console.log(`  · DeepSeek Harness: ${baseUrl}`);
  rl.close();
}

main().catch((error) => {
  console.error('启动出错:', error?.message ?? error);
  process.exit(1);
});
