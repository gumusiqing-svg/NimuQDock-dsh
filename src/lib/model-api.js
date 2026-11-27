// 统一的模型调用层：本地 Ollama（/api/generate）或任意 OpenAI 兼容接口（/chat/completions）。
//
// 配置形状（每个使用方传自己的小配置对象即可）：
//   { backend: 'ollama' | 'openai', url, baseUrl, model, apiKey, apiKeyFile,
//     options, temperature, maxTokens, timeoutMs }
//
// 为什么需要它：表情识图、看图描述、每日摘要这些能力原本都写死 Ollama 11434，
// 搬到没有 GPU 的服务器后全部失效；抽一层之后换云端只改配置。
import fs from 'node:fs';

/** 读 API key：优先 apiKey 字段，其次 apiKeyFile 文件内容。 */
export function apiKeyOf(cfg) {
  if (cfg?.apiKey) return String(cfg.apiKey).trim();
  if (cfg?.apiKeyFile) {
    try {
      return fs.readFileSync(cfg.apiKeyFile, 'utf8').trim();
    } catch {
      return '';
    }
  }
  return '';
}

/** 是否为 OpenAI 兼容后端。 */
export function isOpenAI(cfg) {
  return String(cfg?.backend ?? 'ollama').toLowerCase() === 'openai';
}

async function postJson(url, body, headers, timeoutMs) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(headers ?? {}) },
      body: JSON.stringify(body),
      signal: ac.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status} ${String(text).slice(0, 200)}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 一次性对话补全（可选带图）。返回纯文本；失败抛错，由调用方决定是否吞掉。
 * @param {{cfg:object, prompt:string, system?:string, json?:boolean,
 *          images?:Array<{base64:string, mime?:string}>, timeoutMs?:number,
 *          temperature?:number, maxTokens?:number}} opts
 */
export async function chat({ cfg = {}, prompt, system, json = false, images = [], timeoutMs, temperature, maxTokens }) {
  const key = apiKeyOf(cfg);
  const temp = temperature ?? cfg.temperature ?? 0.2;
  const maxTok = maxTokens ?? cfg.maxTokens;
  if (isOpenAI(cfg)) {
    const base = String(cfg.baseUrl ?? 'https://open.bigmodel.cn/api/paas/v4').replace(/\/+$/, '');
    const userContent = images.length
      ? [
          ...images.map((img) => ({
            type: 'image_url',
            image_url: { url: `data:${img.mime || 'image/png'};base64,${img.base64}` },
          })),
          { type: 'text', text: prompt },
        ]
      : prompt;
    const body = {
      model: cfg.model,
      messages: [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: userContent }],
      temperature: temp,
    };
    if (json) body.response_format = { type: 'json_object' };
    if (maxTok) body.max_tokens = maxTok;
    const j = await postJson(
      `${base}/chat/completions`,
      body,
      key ? { authorization: `Bearer ${key}` } : {},
      Number(timeoutMs ?? cfg.timeoutMs ?? 60000),
    );
    const content = j?.choices?.[0]?.message?.content;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) return content.map((c) => c?.text ?? '').join('');
    return '';
  }
  // 本地 Ollama
  const url = String(cfg.url ?? cfg.baseUrl ?? 'http://127.0.0.1:11434').replace(/\/+$/, '');
  const body = {
    model: cfg.model,
    prompt,
    stream: false,
    ...(system ? { system } : {}),
    ...(json ? { format: 'json' } : {}),
    ...(images.length ? { images: images.map((i) => i.base64) } : {}),
    keep_alive: cfg.keepAlive ?? '30m',
    options: cfg.options ?? { temperature: temp, ...(maxTok ? { num_predict: maxTok } : {}) },
  };
  const j = await postJson(url + '/api/generate', body, {}, Number(timeoutMs ?? cfg.timeoutMs ?? 60000));
  return String(j?.response ?? '');
}
