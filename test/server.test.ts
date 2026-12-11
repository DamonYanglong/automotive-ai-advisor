import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { createAdvisorServer } from '../src/server.ts';
import { SessionStore, type Session } from '../src/session-store.ts';

delete process.env.OPENAI_API_KEY;
delete process.env.OPENAI_MODEL;

test('advisor sessions isolate chat and authorize the simulated handoff once', async t => {
  const store = new SessionStore(':memory:');
  const server = createAdvisorServer(store);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    store.close();
  });

  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}`;

  async function post(path: string, body: object, cookie?: string) {
    return fetch(`${url}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(body),
    });
  }

  const { scenarios } = await fetch(`${url}/api/scenarios`).then(response => response.json()) as {
    scenarios: { id: string }[];
  };
  assert.ok(scenarios.length);
  assert.equal((await fetch(`${url}/api/session`)).status, 404);

  async function start() {
    const response = await post('/api/sessions', { scenarioId: scenarios[0].id });
    assert.equal(response.status, 201);
    const header = response.headers.get('set-cookie');
    assert.ok(header);
    assert.ok(header.includes('HttpOnly'));
    const cookie = header.split(';')[0];
    const session = await response.json() as Session;
    assert.notEqual(cookie, `advisor_session=${session.id}`);
    return { cookie, session };
  }

  const first = await start();
  const second = await start();
  assert.notEqual(first.session.id, second.session.id);
  assert.equal((await fetch(`${url}/api/session`, {
    headers: { Cookie: `advisor_session=${first.session.id}` },
  })).status, 404);
  assert.equal((await post('/api/session/handoff', { decision: 'accept' }, first.cookie)).status, 409);

  const message = { message: 'I would like to book a test drive.' };
  const answered = await post('/api/session/messages', message, first.cookie);
  assert.equal(answered.status, 200);
  const offered = await answered.json() as Session;
  assert.equal(offered.handoff, 'offered');
  assert.equal(offered.messages.length, 2);
  assert.ok(offered.messages[1].citations?.length);
  const isolated = await fetch(`${url}/api/session`, { headers: { Cookie: second.cookie } });
  assert.deepEqual(await isolated.json(), second.session);

  const accept = () => post('/api/session/handoff', { decision: 'accept' }, first.cookie);
  const confirmations = await Promise.all([accept(), accept()]);
  for (const confirmation of confirmations) {
    assert.equal(confirmation.status, 200);
    assert.equal((await confirmation.json() as Session).handoff, 'accepted');
  }
  assert.equal((await post('/api/session/handoff', { decision: 'decline' }, first.cookie)).status, 409);

  const optOut = await post('/api/session/opt-out', {}, second.cookie);
  assert.equal(optOut.status, 200);
  assert.equal((await optOut.json() as Session).optedOut, true);
  const afterOptOut = await post('/api/session/messages', message, second.cookie);
  assert.equal(afterOptOut.status, 200);
  const state = await afterOptOut.json() as Session;
  assert.equal(state.messages.length, 2);
  assert.equal(state.handoff, 'none');
  assert.equal((await post('/api/session/handoff', { decision: 'accept' }, second.cookie)).status, 409);

  assert.equal((await post('/api/session/messages', { message: 'x'.repeat(1001) }, first.cookie)).status, 400);
  assert.equal((await post('/api/session/messages', { message: 'x'.repeat(5000) }, first.cookie)).status, 413);
  assert.equal((await fetch(`${url}/src/session-store.ts`)).status, 404);
});
