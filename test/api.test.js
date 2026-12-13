import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';
import { classifyByRules } from '../server/classify.js';

const dir = mkdtempSync(join(tmpdir(), 'happening-'));
const codes = new Map();
let server, base;

before(async () => {
  const app = createApp({
    dbPath: join(dir, 'test.db'), uploadDir: join(dir, 'uploads'), secret: 'test-secret',
    sendCode: async (email, code) => codes.set(email, code),
    classify: async (e) => classifyByRules(e),
  });
  await new Promise((ok) => { server = app.listen(0, ok); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });

function client() {
  let cookie = '';
  return async (path, { method = 'GET', body, headers = { 'X-Requested-With': 'happening' } } = {}) => {
    const form = body instanceof FormData;
    const res = await fetch(base + path, {
      method,
      headers: { ...headers, cookie, ...(body && !form && { 'Content-Type': 'application/json' }) },
      body: body && !form ? JSON.stringify(body) : body,
    });
    cookie = res.headers.get('set-cookie')?.split(';')[0] ?? cookie;
    return { status: res.status, ...(await res.json()) };
  };
}

async function member(email, verify = true) {
  const api = client();
  await api('/auth/signup', { method: 'POST', body: { name: email.split('@')[0], email, password: 'password123' } });
  if (verify) await api('/auth/verify', { method: 'POST', body: { code: codes.get(email) } });
  return api;
}

function eventForm(extra = {}) {
  const f = new FormData();
  const fields = {
    title: 'Developer Hackathon', description: 'A full day of coding with friends.', venue: 'Hall A',
    starts_at: new Date(Date.now() + 86_400_000).toISOString(), lat: '12.97', lng: '77.59', ...extra,
  };
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

test('unverified users cannot post; wrong codes lock out', async () => {
  const api = await member('new@example.com', false);
  assert.equal((await api('/events', { method: 'POST', body: eventForm() })).status, 403);
  const right = codes.get('new@example.com');
  const wrong = right === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) assert.equal((await api('/auth/verify', { method: 'POST', body: { code: wrong } })).status, 400);
  assert.equal((await api('/auth/verify', { method: 'POST', body: { code: right } })).status, 400);
});

test('post, classify, filter, RSVP and attendee privacy', async () => {
  const host = await member('host@example.com');
  const guest = await member('guest@example.com');
  const { event } = await host('/events', { method: 'POST', body: eventForm() });
  assert.equal(event.category, 'technical');

  let res = await guest(`/events/${event.id}/rsvp`, { method: 'PUT', body: { status: 'interested' } });
  assert.equal(res.event.interested, 1);
  res = await guest(`/events/${event.id}/rsvp`, { method: 'PUT', body: { status: 'going' } });
  assert.deepEqual([res.event.going, res.event.interested], [1, 0]);

  res = await host(`/events/${event.id}`);
  assert.deepEqual(res.event.attendees.map((a) => [a.name, a.status]), [['guest', 'going']]);
  assert.equal((await client()(`/events/${event.id}`)).event.attendees, null);

  assert.equal((await client()('/events?category=technical&lat=12.97&lng=77.59&radius=5')).events.length, 1);
  assert.equal((await client()('/events?lat=28.6&lng=77.2&radius=5')).events.length, 0);
  assert.equal((await client()('/events?category=sports')).events.length, 0);
  assert.equal((await guest('/events?mine=going')).events.length, 1);
  assert.equal((await guest(`/events/${event.id}`, { method: 'DELETE' })).status, 403);
});

test('rejects bad input, fake images, missing CSRF header and duplicate email', async () => {
  const api = await member('strict@example.com');
  const past = new Date(Date.now() - 2 * 86_400_000).toISOString();
  assert.equal((await api('/events', { method: 'POST', body: eventForm({ starts_at: past }) })).status, 400);
  const fake = eventForm();
  fake.set('image', new Blob(['<script>x</script>'], { type: 'image/png' }), 'x.png');
  assert.equal((await api('/events', { method: 'POST', body: fake })).status, 400);
  assert.equal((await api('/events', { method: 'POST', body: eventForm(), headers: {} })).status, 403);
  const dup = await client()('/auth/signup', { method: 'POST', body: { name: 'xx', email: 'STRICT@example.com', password: 'password123' } });
  assert.equal(dup.status, 409);
});

test('three reports hide an event from others', async () => {
  const host = await member('h2@example.com');
  const { event } = await host('/events', { method: 'POST', body: eventForm({ title: 'Spam hackathon' }) });
  for (const n of [1, 2, 3]) await (await member(`r${n}@example.com`))(`/events/${event.id}/report`, { method: 'POST' });
  assert.equal((await client()(`/events/${event.id}`)).status, 404);
  assert.equal((await host(`/events/${event.id}`)).status, 200);
});
