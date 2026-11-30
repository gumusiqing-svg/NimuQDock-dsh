#!/usr/bin/env node
// Combine per-conversation long-term memories before enabling sharedAcrossConversations.
// Existing per-conversation files are kept for rollback.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const stateDir = path.resolve(process.argv[2] ?? path.join(root, 'state', 'persona'));
const targetDir = path.join(stateDir, 'shared');
const targetFile = path.join(targetDir, 'memory.json');
const all = new Map();
let sourceCount = 0;

for (const dir of fs.readdirSync(stateDir, { withFileTypes: true })) {
  if (!dir.isDirectory()) continue;
  const file = path.join(stateDir, dir.name, 'memory.json');
  if (!fs.existsSync(file)) continue;
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(parsed.entries)) throw new Error(`记忆格式错误：${file}`);
  sourceCount += parsed.entries.length;
  for (const entry of parsed.entries) {
    if (!entry || typeof entry.text !== 'string' || !entry.text.trim()) continue;
    const sig = `${String(entry.target ?? '')}\0${entry.text.trim()}`;
    const old = all.get(sig);
    if (!old) {
      all.set(sig, { ...entry, text: entry.text.trim() });
      continue;
    }
    old.createdAt = Math.min(Number(old.createdAt) || Infinity, Number(entry.createdAt) || Infinity);
    old.lastUsedAt = Math.max(Number(old.lastUsedAt) || 0, Number(entry.lastUsedAt) || 0);
    old.keywords = [...new Set([...(old.keywords ?? []), ...(entry.keywords ?? [])])].slice(0, 10);
  }
}

fs.mkdirSync(targetDir, { recursive: true });
if (fs.existsSync(targetFile)) fs.copyFileSync(targetFile, `${targetFile}.bak`);
const temp = `${targetFile}.tmp`;
fs.writeFileSync(temp, JSON.stringify({ entries: [...all.values()], updatedAt: Date.now() }, null, 2) + '\n', { mode: 0o600 });
fs.renameSync(temp, targetFile);
console.log(`已合并 ${sourceCount} 条来源记忆，去重后 ${all.size} 条；原文件保留：${targetFile}`);
