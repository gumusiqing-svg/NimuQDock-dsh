import assert from 'node:assert/strict';
import { parseLinuxWindows } from '../src/lib/linux-desktop.js';

assert.deepEqual(parseLinuxWindows('0x04a00001  0 server QQ 聊天\n0x05000002 -1 server Chromium\n'), [
  { id: '0x04a00001', title: 'QQ 聊天' },
  { id: '0x05000002', title: 'Chromium' },
]);
console.log('Linux 窗口列表解析通过');
