// 图片预处理：给视觉模型喂「能读的图」。
//
// 为什么需要：QQ 把动图表情按 .jpg 文件名下发，字节其实是 GIF；
// 智谱 glm-4v 对 GIF 直接报 1210「图片输入格式/解析错误」，
// 所以动图取第一帧转 PNG，超大图顺手缩到 1280px 以内（省 token、避免超限）。
//
// 依赖：python3 + Pillow（`pip install pillow`）。失败时原样返回，调用方自己兜底。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PY = process.platform === 'win32' ? 'py' : 'python3';

const CONVERT = `
import sys
from PIL import Image
src, dst, maxpx = sys.argv[1], sys.argv[2], int(sys.argv[3])
im = Image.open(src)
try:
    im.seek(0)
except Exception:
    pass
if im.mode in ('RGBA', 'LA', 'P', 'PA'):
    im = im.convert('RGBA')
    bg = Image.new('RGB', im.size, (255, 255, 255))
    bg.paste(im, mask=im.split()[-1])
    im = bg
else:
    im = im.convert('RGB')
w, h = im.size
if max(w, h) > maxpx:
    s = maxpx / float(max(w, h))
    im = im.resize((max(1, int(w * s)), max(1, int(h * s))), Image.LANCZOS)
im.save(dst, 'PNG')
print(im.size[0], im.size[1])
`;

/**
 * 把任意图片字节整理成视觉模型可接受的 PNG。
 * @param {Buffer} buf 原始字节
 * @param {string} mime 嗅探出来的 mime
 * @param {{maxPx?:number, maxBytes?:number}} opts 超过 maxBytes 或动图/webp 才转换
 * @returns {{buf: Buffer, mime: string, converted: boolean, note?: string}}
 */
export function prepareForVision(buf, mime, { maxPx = 1280, maxBytes = 1_200_000 } = {}) {
  const needConvert = /gif|webp/.test(String(mime)) || buf.length > maxBytes;
  if (!needConvert) return { buf, mime: mime || 'image/png', converted: false };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vis-'));
  const src = path.join(dir, 'in.bin');
  const dst = path.join(dir, 'out.png');
  try {
    fs.writeFileSync(src, buf);
    const r = spawnSync(PY, ['-c', CONVERT, src, dst, String(maxPx)], { timeout: 20000, encoding: 'utf8' });
    if (r.status !== 0 || !fs.existsSync(dst)) {
      return { buf, mime: mime || 'image/png', converted: false, note: (r.stderr || '').slice(0, 120) };
    }
    const out = fs.readFileSync(dst);
    return { buf: out, mime: 'image/png', converted: true };
  } catch (e) {
    return { buf, mime: mime || 'image/png', converted: false, note: String(e?.message ?? e) };
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
}
