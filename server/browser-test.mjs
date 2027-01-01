
import * as cloud from '/src/modules/cloud-client/index.js';
const q = new URLSearchParams(location.search);
const out = document.getElementById('out');
const action = q.get('action') || 'heartbeat';
const qid = q.get('qid') || ('browser-' + (q.get('code') || 'q'));
const classId = q.get('classId') || null;
try {
  if (q.get('server')) cloud.setServer(q.get('server'));
  const role = q.get('role') || 'teacher';
  if (role === 'teacher') await cloud.loginTeacher(q.get('u'), q.get('p'));
  else await cloud.joinStudent(q.get('code'), q.get('name'));
  await cloud.presence(q.get('device') || role);
  let result = { role, action };
  if (action === 'push') {
    result.push = await cloud.raw('/api/sync/push', { method: 'POST', body: { changes: [{
      entity: 'question', entityId: qid, op: 'upsert', baseRev: 0, classId,
      payload: { id: qid, stem: '浏览器原题', subject: 'math', parts: [{ answer: '1' }] },
    }] } });
  } else if (action === 'update') {
    const pulled = await cloud.raw('/api/sync/pull?cursor=0');
    const ch = pulled.changes.find((x) => x.entityId === qid);
    result.rev = ch?.rev;
    result.push = await cloud.raw('/api/sync/push', { method: 'POST', body: { changes: [{
      entity: 'question', entityId: qid, op: 'upsert', baseRev: ch?.rev || 0, classId,
      payload: { id: qid, stem: q.get('stem') || '浏览器改的', subject: 'math', parts: [{ answer: '2' }] },
    }] } });
  } else if (action === 'conflict') {
    const pulled = await cloud.raw('/api/sync/pull?cursor=0');
    const ch = pulled.changes.find((x) => x.entityId === qid);
    result.rev = ch?.rev;
    result.push = await cloud.raw('/api/sync/push', { method: 'POST', body: { changes: [{
      entity: 'question', entityId: qid, op: 'upsert', baseRev: q.get('baseRev') || 0, classId,
      payload: { id: qid, stem: '浏览器冲突版', subject: 'math', parts: [{ answer: '3' }] },
    }] } });
    result.conflict = result.push.conflicts?.[0] || null;
  }
  out.textContent = JSON.stringify({ ok: true, ...result }, null, 2);
} catch (e) {
  out.textContent = JSON.stringify({ ok: false, error: e.message }, null, 2);
}
