#!/usr/bin/env node
// install-presets-patch.mjs — 把 qq-chat / qq-agent 两套 preset 以
// `@deepseek-ai/dsh-agent-preset` 行内联写进 profile 的 cordis.patch.yml。
//
// 为什么需要：DSH 0.2 在部分环境（Linux / web profile）里不会加载
// `~/.dsh/.agent-presets/` 下的独立 preset 目录，只在 profile 补丁里认行内定义。
// 另外行内 persona 的 prefix 必须自己清洗 —— 0.2 的 persona 段只注册了
// `provider` / `model` 两个变量，文本里残留 `{{cwd}}` 会让整轮 agent 失败：
//   unknown prompt variable "{{cwd}}" in section "deployment:persona-prefix"
//
// 幂等：已有 BEGIN/END 段就替换；已有 preset 行但没有标记段（旧版手写）就只做
// `{{cwd}}` 清洗，不动结构；两者都没有才追加整段。
//
// 用法：node scripts/install-presets-patch.mjs [profile]
// 环境变量：DSH_HOME（默认 ~/.dsh）
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = process.env.NIMU_REPO || path.resolve(HERE, '..');
const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
const PROFILE = process.argv[2] || process.env.NIMU_PROFILE || 'web';

export const PRESET_BEGIN = '# === nimuqdock linux presets BEGIN ===';
export const PRESET_END = '# === nimuqdock linux presets END ===';
const PRESETS = [
  { dir: 'qq-chat', id: 'qq-chat', order: 10 },
  { dir: 'qq-agent', id: 'qq-agent', order: 11 },
];

const log = (msg) => console.log(`[presets-patch] ${msg}`);

function readIfExists(file) {
  try {
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  } catch {
    return '';
  }
}

// 0.2 的 persona 段只认 {{model}}：{cwd} 必须在写进 prefix 之前清掉
export function sanitizeCwdVars(text) {
  return text
    .replace(/[ \t]*Your working directory is \{\{cwd\}\}\./g, '')
    .replace(/\{\{cwd\}\}/g, '')
    .replace(/[ \t]+$/gm, '');
}

// preset.yml 是平铺的 key: value，够用，不引 yaml 依赖
function parsePresetMeta(text) {
  const meta = {};
  for (const line of text.split('\n')) {
    const m = /^(name|description|order):\s*(.*)$/.exec(line);
    if (m) meta[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
  }
  return meta;
}

const q = (s) => JSON.stringify(String(s ?? ''));

// 从现有补丁段里捞回 preset 的显示名/描述/顺序（preset.yml 丢了的旧部署）
function extractExistingMeta(text, id) {
  const out = { name: '', description: '', order: '' };
  if (!text) return out;
  const start = text.indexOf(`- id: preset-${id}`);
  if (start < 0) return out;
  const rest = text.slice(start + 1);
  const next = rest.search(/- id: preset-[\w-]+/);
  const section = next >= 0 ? rest.slice(0, next) : rest;
  const name = /^\s{8}name:\s*(.+)$/m.exec(section);
  const desc = /^\s{8}description:\s*(.+)$/m.exec(section);
  const order = /^\s{8}order:\s*(\d+)\s*$/m.exec(section);
  if (name) out.name = name[1].trim().replace(/^["']|["']$/g, '');
  if (desc) out.description = desc[1].trim().replace(/^["']|["']$/g, '');
  if (order) out.order = order[1];
  return out;
}

export function buildPresetBlock({ dshHome = DSH_HOME, repo = REPO, existingText = '' } = {}) {
  const rows = [];
  for (const preset of PRESETS) {
    const base = path.join(dshHome, '.agent-presets', preset.dir);
    const repoBase = path.join(repo, 'dsh', 'agent-presets', preset.dir);
    // 已安装的优先（__NODE__/__REPO__ 已替换），缺失时退回仓库源文件
    let body = readIfExists(path.join(base, 'agent.cordis.yml')) || readIfExists(path.join(repoBase, 'agent.cordis.yml'));
    if (!body) continue;
    const metaText =
      readIfExists(path.join(base, 'preset.yml')).trim() || readIfExists(path.join(repoBase, 'preset.yml'));
    const meta = parsePresetMeta(metaText);
    // preset.yml 都拿不到时（旧部署），沿用补丁里已有的名称/描述，别把界面名改没
    if (!meta.name || !meta.description) {
      const kept = extractExistingMeta(existingText, preset.id);
      meta.name = meta.name || kept.name;
      meta.description = meta.description || kept.description;
      meta.order = meta.order || kept.order;
    }

    body = sanitizeCwdVars(body)
      .replaceAll('__NODE__', process.execPath)
      .replaceAll('__REPO__', repo)
      // 独立 preset 里的相对插件路径（./qq-tool-restrict.mjs）在行内定义时
      // 会按 profile 目录解析 → 必须换成 preset 目录的绝对路径
      .replace(/(name:[ \t]*)\.[\\/]([\w.-]+\.mjs)/g, `$1${path.join(base, '$2').replace(/\\/g, '/')}`);
    // persona 段在行内 preset 里叫 prefix（text 只适用于独立 preset 文件）
    body = body.replace(/^(\s*)text:\s*>-\s*$/m, '$1prefix: >-');

    const indented = body
      .split('\n')
      .map((line) => (line.trim() ? `          ${line}` : ''))
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trimEnd();

    rows.push(
      [
        `    - id: preset-${preset.id}`,
        "      name: '@deepseek-ai/dsh-agent-preset'",
        '      config:',
        `        id: ${preset.id}`,
        `        name: ${q(meta.name || preset.id)}`,
        `        description: ${q(meta.description || '')}`,
        `        order: ${Number(meta.order) || preset.order}`,
        '        plugins:',
        indented,
      ].join('\n'),
    );
  }
  if (rows.length === 0) return '';
  return [PRESET_BEGIN, '- insert:', ...rows, PRESET_END, ''].join('\n');
}

export function applyPresetPatch({ dshHome = DSH_HOME, profile = PROFILE, repo = REPO } = {}) {
  const profileDir = path.join(dshHome, 'profiles', profile);
  const patchFile = path.join(profileDir, 'cordis.patch.yml');
  fs.mkdirSync(profileDir, { recursive: true });

  let text = readIfExists(patchFile);
  const block = buildPresetBlock({ dshHome, repo, existingText: text });

  if (text.includes(PRESET_BEGIN) && text.includes(PRESET_END)) {
    if (!block) {
      // 没有可用的 preset 源，保留原段，只清洗变量
      const next = sanitizeCwdVars(text);
      if (next !== text) fs.writeFileSync(patchFile, next, 'utf8');
      return { action: 'sanitized', file: patchFile };
    }
    const re = new RegExp(
      `${PRESET_BEGIN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${PRESET_END.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`,
    );
    const next = sanitizeCwdVars(text).replace(re, block.trimEnd());
    fs.writeFileSync(patchFile, next.endsWith('\n') ? next : `${next}\n`, 'utf8');
    return { action: 'rewritten', file: patchFile };
  }

  // 旧版手写段（没有标记）：只清洗 {{cwd}}，不改变结构
  if (/^[ \t]*-[ \t]*id:[ \t]*preset-qq-(chat|agent)\b/m.test(text)) {
    const next = sanitizeCwdVars(text);
    if (next !== text) fs.writeFileSync(patchFile, next, 'utf8');
    return { action: next !== text ? 'sanitized' : 'unchanged', file: patchFile };
  }

  if (!block) return { action: 'skipped', file: patchFile };
  const next = `${sanitizeCwdVars(text).trimEnd()}\n${text.trim() ? '\n' : ''}${block}`;
  fs.writeFileSync(patchFile, next, 'utf8');
  return { action: 'appended', file: patchFile };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = applyPresetPatch();
  log(`${result.action} → ${result.file}`);
  if (result.action === 'skipped') {
    log('没有找到 .agent-presets/qq-*，先跑 setup-dsh.mjs');
    process.exitCode = 1;
  }
}
