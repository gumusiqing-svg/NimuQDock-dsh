import { execFileSync } from 'node:child_process';

/** Linux X11 桌面截图；DISPLAY 指向实际桌面（无桌面服务器需先提供 Xvfb）。 */
export function listLinuxWindows() {
  if (!process.env.DISPLAY) throw new Error('未设置 DISPLAY，无法列出桌面窗口');
  const rows = execFileSync('wmctrl', ['-l'], { encoding: 'utf8', timeout: 20000 });
  return parseLinuxWindows(rows);
}

export function parseLinuxWindows(rows) {
  return String(rows).split(/\r?\n/).map((line) => {
    const match = /^(0x[\da-f]+)\s+\S+\s+\S+\s+(.+)$/i.exec(line.trim());
    return match && { id: match[1], title: match[2] };
  }).filter(Boolean);
}

export function captureLinuxDesktop(outFile, title = '') {
  if (!process.env.DISPLAY) throw new Error('未设置 DISPLAY，无法截图');
  const target = title.trim()
    ? listLinuxWindows().find((window) => window.title.toLowerCase().includes(title.trim().toLowerCase()))
    : null;
  if (title.trim() && !target) throw new Error(`未找到窗口：${title}`);
  execFileSync('import', ['-window', target?.id ?? 'root', outFile], { timeout: 45000 });
}
