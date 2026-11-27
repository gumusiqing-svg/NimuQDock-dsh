import assert from 'node:assert/strict';
import { startPump } from '../src/core/pump.js';

const abort = new AbortController();
const settled = [];
const cases = [
  ['group:1', 'GROUP_FAIL', false],
  ['private:2', 'BLOCKED', false],
  ['private:2', 'OK', true],
  ['private:2', 'FORMAT', false],
];

const api = {
  events: {
    async *mux() {
      for (let i = 0; i < cases.length; i++) {
        const [key, text] = cases[i];
        const sessionId = `${key}:${i}`;
        const frame = (event) => ({ payload: { type: 'session/event', sessionId, event } });
        yield frame({ type: 'turn/start', data: { turn: i } });
        yield frame({ type: 'assistant/message', data: { turn: i, message: { content: [{ type: 'text', text }] } } });
        yield frame({ type: 'turn/end', data: { turn: i, reason: { kind: 'completed' } } });
      }
      abort.abort();
    },
  },
};
const sender = {
  plainOf: (text) => text === 'FORMAT' ? '' : text,
  audit: () => ({ blocked: false }),
  async sendToQQ(_key, text) {
    if (text === 'GROUP_FAIL') throw new Error('QQ offline');
    if (text === 'BLOCKED') return { sent: 0, blocked: true };
    return { sent: 1, blocked: false };
  },
};
const router = {
  getMode: () => 'agent',
  modeFor: () => 'agent',
  onAgentTurnEnd: (key, { replied }) => settled.push([key, replied]),
};
const sessions = { keyOf: (sessionId) => sessionId.split(':').slice(0, 2).join(':') };
const { running } = startPump({ api, cfg: {}, sessions, sender, router, log: () => {}, signal: abort.signal });
await running;
assert.deepEqual(settled, cases.map(([key, , replied]) => [key, replied]));
console.log('pump 回合结算：发送失败、拦截、成功及空文本均符合预期');
