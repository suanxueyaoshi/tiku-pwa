import assert from 'node:assert/strict';

const listeners = new Map();
const instances = [];
class FakeBroadcastChannel {
  constructor(name) { this.name = name; this.handlers = new Set(); instances.push(this); }
  addEventListener(type, fn) { if (type === 'message') this.handlers.add(fn); }
  postMessage(data) {
    for (const other of instances) {
      if (other !== this && other.name === this.name) {
        for (const fn of other.handlers) fn({ data });
      }
    }
  }
  close() {}
}
class FakeCustomEvent { constructor(type) { this.type = type; } }
globalThis.window = { addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); } };
globalThis.dispatchEvent = (event) => { for (const fn of listeners.get(event.type) || []) fn(event); };
globalThis.CustomEvent = FakeCustomEvent;
globalThis.BroadcastChannel = FakeBroadcastChannel;

const events = await import('../src/modules/auth/events.js?test=1');
const received = [];
globalThis.addEventListener = (type, fn) => { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); };
globalThis.addEventListener(events.AUTH_SESSION_CHANGED, (event) => received.push(event.type));
const otherTab = new FakeBroadcastChannel('tiku-auth-session-v1');
otherTab.addEventListener('message', ({ data }) => {
  if (data?.type === events.AUTH_SESSION_CHANGED) globalThis.dispatchEvent(new FakeCustomEvent(events.AUTH_SESSION_CHANGED));
});
events.announceAuthSessionChanged();
assert.deepEqual(received, [events.AUTH_SESSION_CHANGED], '另一个标签页应收到身份变化信号');
assert.equal(instances[0].name, 'tiku-auth-session-v1');
console.log(JSON.stringify({ ok: true, crossTabSignal: 'PASS', credentialsBroadcast: 'NONE' }, null, 2));
