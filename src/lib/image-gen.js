// 文生图：统一走 OpenAI 兼容的 /images/generations（默认智谱 cogview-3-flash，免费带水印）。
import fs from 'node:fs';
import { apiKeyOf, isOpenAI } from './model-api.js';

const DEFAULT_BASE = 'https://open.bigmodel.cn/api/paas/v4';
const DEFAULT_MODEL = 'cogview-3-flash';

/**
 * 生成一张图并取回字节。
 * @param {{cfg?: object, prompt: string, size?: string, timeoutMs?: number}} p
 * cfg: { backend, baseUrl, model, apiKeyFile, size, timeoutMs }
 * @returns {Promise<{buf: Buffer, mime: string, model: string}>}
 */
export async function generateImage({ cfg = {}, prompt, size, timeoutMs }) {
  if (!isOpenAI(cfg)) throw new Error('未配置文生图后端（需要 backend=openai）');
  const baseUrl = String(cfg.baseUrl ?? DEFAULT_BASE).replace(/\/+$/, '');
  const model = String(cfg.model ?? DEFAULT_MODEL);
  const key = apiKeyOf(cfg);
  if (!key) throw new Error('缺少文生图 API key');

  const body = JSON.stringify({ model, prompt: String(prompt), size: size ?? cfg.size ?? '1024x1024' });
  const res = await fetch(`${baseUrl}/images/generations`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body,
    signal: AbortSignal.timeout(Number(timeoutMs ?? cfg.timeoutMs ?? 60_000)),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`文生图 HTTP ${res.status}: ${text.slice(0, 200)}`);
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`文生图返回非 JSON: ${text.slice(0, 120)}`);
  }
  const item = json?.data?.[0];
  if (item?.b64_json) {
    return { buf: Buffer.from(item.b64_json, 'base64'), mime: 'image/png', model };
  }
  const url = item?.url;
  if (!url) throw new Error(`文生图没有返回图片: ${text.slice(0, 160)}`);

  const img = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!img.ok) throw new Error(`下载生成图失败 HTTP ${img.status}`);
  const buf = Buffer.from(await img.arrayBuffer());
  if (buf.length > 8 * 1024 * 1024) throw new Error('生成图超过 8MB');
  const mime = img.headers.get('content-type')?.split(';')[0] || 'image/png';
  return { buf, mime, model };
}

/** 配置里的文生图段落（social.imageGen），缺省回退到视觉模型的同款 key。 */
export function imageGenConfig(cfg = {}) {
  const g = cfg.social?.imageGen ?? cfg.imageGen ?? {};
  const v = cfg.social?.vision ?? cfg.vision ?? {};
  return {
    backend: g.backend ?? (v.apiKeyFile ? 'openai' : ''),
    baseUrl: g.baseUrl ?? v.baseUrl ?? DEFAULT_BASE,
    model: g.model ?? DEFAULT_MODEL,
    apiKeyFile: g.apiKeyFile ?? v.apiKeyFile ?? '',
    size: g.size ?? '1024x1024',
    timeoutMs: g.timeoutMs ?? 60_000,
  };
}

export function readKeyFile(file) {
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    return '';
  }
}
