// relay.test.mjs — LAN transport module (mod/net/lan_relay.cjs) tests.
// Exercises the relay directly over loopback: TCP roundtrips, multi-client
// broadcast, malformed input, size guard, port fallback and UDP discovery.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import dgram from 'node:dgram';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  LanRelay, PROTOCOL_MAGIC, DISCOVER_MSG, MAX_LINE_BYTES, DEFAULT_TCP_PORT_START, DEFAULT_TCP_PORT_END, DEFAULT_UDP_PORT,
} = require('../net/lan_relay.cjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, timeout = 5000, label = 'condition') {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > timeout) throw new Error(`waitFor timeout: ${label}`);
    await sleep(15);
  }
}
function collect(relay) {
  const evs = [];
  relay.on((e) => evs.push(e));
  return evs;
}
function freeTcpPort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '0.0.0.0', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}
function listenBlocker() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '0.0.0.0', () => resolve(s));
  });
}
function newHost(opts = {}) {
  return new LanRelay({ tcpPortStart: 0, udpPort: 0, ...opts });
}

test('relay: constants + localIps', () => {
  assert.equal(PROTOCOL_MAGIC, 'PKR-LAN');
  assert.equal(DISCOVER_MSG, 'PKR_DISCOVER');
  assert.equal(DEFAULT_TCP_PORT_START, 41999);
  assert.equal(DEFAULT_TCP_PORT_END, 42009);
  assert.equal(DEFAULT_UDP_PORT, 41998);
  assert.equal(MAX_LINE_BYTES, 256 * 1024);
  const relay = new LanRelay();
  const ips = relay.localIps();
  assert.ok(Array.isArray(ips));
  for (const ip of ips) {
    assert.equal(typeof ip, 'string');
    assert.match(ip, /^\d{1,3}(\.\d{1,3}){3}$/);
    assert.notEqual(ip, '127.0.0.1');
  }
  assert.equal(relay.isHosting(), false);
  assert.equal(relay.isDiscovering(), false);
  assert.equal(relay.isJoined(), false);
  assert.equal(relay.hostSend('c1', { t: 'x' }), false);
  assert.equal(relay.hostBroadcast({ t: 'x' }), 0);
  assert.equal(relay.send({ t: 'x' }), false);
  assert.equal(relay.leave(), false);
  assert.equal(relay.discoverStop(), false);
});

test('relay: hostStart picks a free port, falls back within the range, honours explicit port, rejects a busy explicit port', async (t) => {
  const blocker = await listenBlocker();
  const busy = blocker.address().port;
  const h1 = newHost();
  const h2 = new LanRelay({ tcpPortStart: busy, tcpPortEnd: busy + 8, udpPort: 0 });
  const h3 = newHost();
  const h4 = newHost();
  t.after(async () => {
    await h1.hostStop();
    await h2.hostStop();
    await h3.hostStop();
    await h4.hostStop();
    await new Promise((r) => blocker.close(r));
  });

  const r1 = await h1.hostStart({ name: 'Table One' });
  assert.equal(r1.ok, true);
  assert.ok(Number.isInteger(r1.port) && r1.port > 0);
  assert.equal(h1.isHosting(), true);
  assert.ok(h1.udpPortBound > 0, 'host bound an ephemeral UDP responder port');

  // range starting at the busy port falls back to another free port in range
  const r2 = await h2.hostStart({ name: 'Table Two' });
  assert.equal(r2.ok, true);
  assert.ok(r2.port > busy && r2.port <= busy + 8, `fallback port ${r2.port} within ${busy}..${busy + 8}`);
  assert.notEqual(r2.port, busy);

  // explicit busy port fails (no fallback when port is pinned)
  const r3 = await h3.hostStart({ name: 'Busy', port: busy });
  assert.equal(r3.ok, false);
  assert.equal(typeof r3.error, 'string');
  assert.equal(h3.isHosting(), false);

  // explicit free port is used exactly
  const free = await freeTcpPort();
  const r4 = await h4.hostStart({ name: 'Pinned', port: free });
  assert.equal(r4.ok, true);
  assert.equal(r4.port, free);

  await h1.hostStop();
  assert.equal(h1.isHosting(), false);
  assert.equal(await h1.hostStop(), false, 'second hostStop is a no-op');
});

test('relay: TCP roundtrip host<->client with JSON objects, big unicode payload and open/client events', async (t) => {
  const host = newHost();
  const client = new LanRelay({ udpPort: 0 });
  t.after(async () => { client.leave(); await host.hostStop(); });
  const hevs = collect(host);
  const cevs = collect(client);

  const r = await host.hostStart({ name: 'Roundtrip' });
  assert.equal(r.ok, true);

  const joinRes = await client.join({ host: '127.0.0.1', port: r.port });
  assert.deepEqual(joinRes, { ok: true });
  assert.equal(client.isJoined(), true);

  await waitFor(() => cevs.find((e) => e.type === 'open'), 2000, 'client open');
  const clientEv = await waitFor(() => hevs.find((e) => e.type === 'client'), 2000, 'host client event');
  assert.equal(typeof clientEv.clientId, 'string');
  assert.ok(clientEv.clientId.length > 0);
  assert.equal(clientEv.address, '127.0.0.1');

  // client -> host hello
  const hello = { t: 'hello', name: 'Guest', flag: 'gb', avatar: { gender: 'f', skin: 2, shirt: { style: 1, color: 4 } } };
  assert.equal(client.send(hello), true);
  const msg1 = await waitFor(() => hevs.find((e) => e.type === 'message'), 2000, 'host message');
  assert.equal(msg1.clientId, clientEv.clientId);
  assert.deepEqual(msg1.data, hello);

  // host -> client big unicode payload
  const bigBlob = '∑🎲é漢♠'.repeat(9000); // ~45k chars, >100 KB UTF-8
  const big = {
    t: 'welcome',
    you: { seat: 1 },
    cfg: { tableName: 'Café ♠ Tábla 日本語 🎉', variantName: "No Limit Hold'em", blinds: { sb: 0.5, bb: 1 } },
    blob: bigBlob,
  };
  assert.ok(Buffer.byteLength(JSON.stringify(big) + '\n', 'utf8') < MAX_LINE_BYTES, 'big payload fits in the guard');
  assert.ok(Buffer.byteLength(bigBlob, 'utf8') > 100 * 1024);
  assert.equal(host.hostSend(clientEv.clientId, big), true);
  const msg2 = await waitFor(() => cevs.find((e) => e.type === 'message'), 3000, 'client message');
  assert.equal(msg2.from, 'host');
  assert.equal(msg2.type, 'message');
  assert.deepEqual(msg2.data, big);
  assert.equal(msg2.data.blob.length, bigBlob.length);

  // second roundtrip object in the other direction (unicode chat)
  const chat = { t: 'chat', text: 'héllo 🌍 — gl all!' };
  assert.equal(host.hostSend(clientEv.clientId, chat), true);
  const msg3 = await waitFor(() => cevs.filter((e) => e.type === 'message')[1], 2000, 'client message 2');
  assert.deepEqual(msg3.data, chat);
  assert.equal(host.hostSend('nope', { t: 'x' }), false);
});

test('relay: multiple clients, broadcast, directed send, clientGone on leave and on raw disconnect', async (t) => {
  const host = newHost();
  const c1 = new LanRelay({ udpPort: 0 });
  const c2 = new LanRelay({ udpPort: 0 });
  const c3 = new LanRelay({ udpPort: 0 });
  t.after(async () => { c1.leave(); c2.leave(); c3.leave(); await host.hostStop(); });
  const hevs = collect(host);
  const e1 = collect(c1);
  const e2 = collect(c2);
  const e3 = collect(c3);
  const r = await host.hostStart({ name: 'Multi' });

  const a = await c1.join({ host: '127.0.0.1', port: r.port });
  const b = await c2.join({ host: '127.0.0.1', port: r.port });
  const c = await c3.join({ host: '127.0.0.1', port: r.port });
  assert.equal(a.ok && b.ok && c.ok, true);
  await waitFor(() => hevs.filter((e) => e.type === 'client').length === 3, 3000, '3 clients');
  const clients = hevs.filter((e) => e.type === 'client');
  assert.equal(new Set(clients.map((x) => x.clientId)).size, 3);
  assert.equal(host.hostClientList().length, 3);

  // broadcast to all
  const ev = { t: 'ev', e: 'handStart', p: { handNo: 1, button: 0, blinds: { sb: 0.5, bb: 1 } } };
  assert.equal(host.hostBroadcast(ev), 3);
  await waitFor(() => e1.some((x) => x.type === 'message') && e2.some((x) => x.type === 'message') && e3.some((x) => x.type === 'message'), 3000, 'broadcast received');
  assert.deepEqual(e1.find((x) => x.type === 'message'), { type: 'message', from: 'host', data: ev });
  assert.deepEqual(e3.find((x) => x.type === 'message').data, ev);

  // directed send reaches only the target
  const cid2 = clients[1].clientId;
  assert.equal(host.hostSend(cid2, { t: 'chat', seat: 1, name: 'Guest2', text: 'only for you' }), true);
  await waitFor(() => e2.filter((x) => x.type === 'message').length === 2, 2000, 'directed message');
  await sleep(150);
  assert.equal(e1.filter((x) => x.type === 'message').length, 1, 'c1 did not get the directed message');
  assert.equal(e3.filter((x) => x.type === 'message').length, 1, 'c3 did not get the directed message');
  assert.equal(e2.filter((x) => x.type === 'message')[1].data.text, 'only for you');

  // explicit leave(): host gets clientGone, leaver does not get 'closed'
  c2.leave();
  const gone = await waitFor(() => hevs.find((x) => x.type === 'clientGone'), 2000, 'clientGone');
  assert.equal(gone.clientId, cid2);
  await sleep(80);
  assert.equal(e2.some((x) => x.type === 'closed'), false, 'explicit leave() does not emit closed');
  assert.equal(host.hostBroadcast({ t: 'ev', e: 'handEnd', p: {} }), 2);
  await waitFor(() => e1.filter((x) => x.type === 'message').length === 2 && e3.filter((x) => x.type === 'message').length === 2, 2000, 'broadcast to remaining 2');
  await sleep(100);
  assert.equal(e2.filter((x) => x.type === 'message').length, 2, 'left client gets nothing more');

  // raw TCP client connecting and disconnecting abruptly -> client + clientGone
  const raw = net.createConnection({ host: '127.0.0.1', port: r.port });
  await new Promise((res) => raw.once('connect', res));
  await waitFor(() => hevs.filter((x) => x.type === 'client').length === 4, 2000, 'raw client event');
  const rawEv = hevs.filter((x) => x.type === 'client')[3];
  raw.destroy();
  await waitFor(() => hevs.filter((x) => x.type === 'clientGone').some((x) => x.clientId === rawEv.clientId), 2000, 'raw clientGone');

  // host closing the connection makes clients emit 'closed'
  await host.hostStop();
  await waitFor(() => e1.some((x) => x.type === 'closed') && e3.some((x) => x.type === 'closed'), 3000, 'clients closed when host stops');
  const closedEv = e1.find((x) => x.type === 'closed');
  assert.equal(typeof closedEv.reason, 'string');
  assert.equal(c1.isJoined(), false);
  assert.equal(c1.send({ t: 'x' }), false);
});

test('relay: host ignores malformed JSON lines (emits error), handles split/CRLF chunks and the size guard', async (t) => {
  const host = newHost();
  t.after(async () => { await host.hostStop(); });
  const hevs = collect(host);
  const r = await host.hostStart({ name: 'Fuzz' });

  const sock = net.createConnection({ host: '127.0.0.1', port: r.port });
  await new Promise((res) => sock.once('connect', res));
  const cev = await waitFor(() => hevs.find((e) => e.type === 'client'), 2000, 'client connected');
  const cid = cev.clientId;

  // garbage lines are ignored + reported, connection survives
  sock.write('this is not json\n');
  sock.write('{"t":"hello", broken\n');
  const err1 = await waitFor(() => hevs.filter((e) => e.type === 'error').length >= 2, 2000, 'parse errors');
  const errs = hevs.filter((e) => e.type === 'error');
  assert.equal(errs[0].where, 'host-parse');
  assert.match(errs[0].error, /malformed/i);
  assert.equal(errs[0].clientId, cid);
  assert.equal(errs[0].type, 'error');
  assert.equal(hevs.filter((e) => e.type === 'message').length, 0);
  void err1;

  // valid lines still work, including two lines in one chunk, split chunks and CRLF
  sock.write('{"t":"chat","text":"one"}\n{"t":"chat","text":"two"}\n');
  sock.write('{"t":"act","han');
  await sleep(40);
  sock.write('dNo":3,"action":"call","amount":1.5}\n');
  sock.write('{"t":"chat","text":"crlf"}\r\n');
  await waitFor(() => hevs.filter((e) => e.type === 'message').length === 4, 2000, '4 messages');
  const msgs = hevs.filter((e) => e.type === 'message').map((m) => m.data);
  assert.deepEqual(msgs, [
    { t: 'chat', text: 'one' },
    { t: 'chat', text: 'two' },
    { t: 'act', handNo: 3, action: 'call', amount: 1.5 },
    { t: 'chat', text: 'crlf' },
  ]);
  assert.ok(hevs.filter((e) => e.type === 'message').every((m) => m.clientId === cid));

  // oversized single line (with newline) -> error, ignored, connection lives on
  const huge = '{"t":"chat","text":"' + 'x'.repeat(300 * 1024) + '"}\n';
  sock.write(huge);
  await waitFor(() => hevs.filter((e) => e.type === 'error').some((e) => /too large/i.test(e.error)), 3000, 'size error');
  sock.write('{"t":"chat","text":"still alive"}\n');
  await waitFor(() => hevs.filter((e) => e.type === 'message').length === 5, 2000, 'message after huge line');
  assert.equal(hevs.filter((e) => e.type === 'message')[4].data.text, 'still alive');
  assert.equal(hevs.filter((e) => e.type === 'error').length, 3);
  sock.destroy();

  // oversized line without newline -> error + socket destroyed
  const sock2 = net.createConnection({ host: '127.0.0.1', port: r.port });
  await new Promise((res) => sock2.once('connect', res));
  await waitFor(() => hevs.filter((e) => e.type === 'client').length === 2, 2000, 'second client');
  const cid2 = hevs.filter((e) => e.type === 'client')[1].clientId;
  sock2.write('{"t":"chat","text":"' + 'y'.repeat(300 * 1024));
  await waitFor(() => hevs.filter((e) => e.type === 'clientGone').some((e) => e.clientId === cid2), 3000, 'oversize client destroyed');
  assert.ok(hevs.filter((e) => e.type === 'error' && e.clientId === cid2).some((e) => /too large/i.test(e.error)));
  assert.equal(host.hostClientList().length, 0);
});

test('relay: client side — malformed host lines are ignored, closed is emitted on server drop, failed joins resolve ok:false', async (t) => {
  // fake host server sending garbage + valid lines then closing
  const fake = net.createServer((socket) => {
    socket.write('garbage-before-welcome\n');
    socket.write('{"t":"welcome","you":{"seat":1},"cfg":{"tableName":"Fake"}}\n');
    socket.write('{"broken\n');
    socket.write('{"t":"ev","e":"handStart","p":{"handNo":1}}\n');
    setTimeout(() => socket.end(), 120);
  });
  await new Promise((res) => fake.listen(0, '127.0.0.1', res));
  const port = fake.address().port;
  const c = new LanRelay({ udpPort: 0 });
  t.after(async () => { c.leave(); await new Promise((r) => fake.close(r)); });
  const evs = collect(c);
  const res = await c.join({ host: '127.0.0.1', port });
  assert.deepEqual(res, { ok: true });
  const closed = await waitFor(() => evs.find((e) => e.type === 'closed'), 3000, 'closed event');
  assert.equal(typeof closed.reason, 'string');
  const msgs = evs.filter((e) => e.type === 'message');
  assert.equal(msgs.length, 2);
  assert.deepEqual(msgs[0], { type: 'message', from: 'host', data: { t: 'welcome', you: { seat: 1 }, cfg: { tableName: 'Fake' } } });
  assert.deepEqual(msgs[1].data, { t: 'ev', e: 'handStart', p: { handNo: 1 } });
  const errs = evs.filter((e) => e.type === 'error');
  assert.equal(errs.length, 2);
  assert.ok(errs.every((e) => e.where === 'parse' && /malformed/i.test(e.error)));
  assert.equal(evs.filter((e) => e.type === 'open').length, 1);

  // joining a closed port -> ok:false + error event
  const dead = await freeTcpPort();
  const c2 = new LanRelay({ udpPort: 0 });
  const evs2 = collect(c2);
  const r2 = await c2.join({ host: '127.0.0.1', port: dead });
  assert.equal(r2.ok, false);
  assert.equal(typeof r2.error, 'string');
  assert.equal(c2.isJoined(), false);
  assert.ok(evs2.some((e) => e.type === 'error' && e.where === 'join'));
  assert.equal(evs2.some((e) => e.type === 'open'), false);
});

test('relay: UDP discovery — found on new/changed info, deduped, lost after expiry/stop, 127.0.0.1 + broadcast', async (t) => {
  const host = newHost();
  const r = await host.hostStart({ name: 'Discovery Table' });
  assert.equal(r.ok, true);
  host.hostSetInfo({ name: 'Discovery Table', variant: 'NLHE', maxSeats: 6, humans: 2, players: 3, open: true });

  const disc = new LanRelay({ discoverPort: host.udpPortBound, discoverIntervalMs: 120, expireMs: 700 });
  const devs = collect(disc);
  t.after(async () => { disc.discoverStop(); await host.hostStop(); });

  // raw UDP query to the host responder (unicast 127.0.0.1)
  const raw = dgram.createSocket('udp4');
  const rawReply = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no UDP reply')), 2000);
    raw.once('message', (msg) => { clearTimeout(timer); resolve(JSON.parse(msg.toString('utf8'))); });
  });
  await new Promise((res) => raw.bind(0, res));
  raw.send(Buffer.from(JSON.stringify({ t: DISCOVER_MSG })), host.udpPortBound, '127.0.0.1');
  const info = await rawReply;
  assert.deepEqual(info, {
    magic: 'PKR-LAN', name: 'Discovery Table', port: r.port, variant: 'NLHE', maxSeats: 6, humans: 2, players: 3, open: true,
  });
  // unknown UDP traffic is ignored (no crash, no reply)
  const before = devs.length;
  raw.send(Buffer.from('hello?'), host.udpPortBound, '127.0.0.1');
  raw.send(Buffer.from(JSON.stringify({ t: 'OTHER' })), host.udpPortBound, '127.0.0.1');
  await sleep(120);
  raw.close();

  // discoverer finds the host (broadcast answers arrive from the LAN address,
  // the unicast query from 127.0.0.1 — id is always `${address}:${port}`)
  assert.equal(disc.discoverStart(), true);
  assert.equal(disc.isDiscovering(), true);
  assert.equal(disc.discoverStart(), true, 'discoverStart is idempotent');
  const found = await waitFor(() => devs.find((e) => e.type === 'found'), 4000, 'found event');
  assert.equal(found.port, r.port);
  assert.match(found.host, /^\d{1,3}(\.\d{1,3}){3}$/);
  assert.equal(found.id, `${found.host}:${r.port}`);
  const hostId = found.id;
  assert.equal(found.name, 'Discovery Table');
  assert.equal(found.variant, 'NLHE');
  assert.equal(found.maxSeats, 6);
  assert.equal(found.humans, 2);
  assert.equal(found.players, 3);
  assert.equal(found.open, true);

  // dedupe: repeated identical replies do not re-emit 'found' for the same id
  await sleep(450);
  assert.equal(devs.filter((e) => e.type === 'found' && e.id === hostId).length, 1, 'no duplicate found events for unchanged info');

  // changed info -> another 'found' with updated fields
  host.hostSetInfo({ players: 4 });
  const found2 = await waitFor(() => devs.filter((e) => e.type === 'found' && e.id === hostId)[1], 3000, 'updated found');
  assert.equal(found2.players, 4);
  assert.equal(found2.humans, 2);
  assert.equal(found2.name, 'Discovery Table');
  host.hostSetInfo({ open: false });
  const found3 = await waitFor(() => devs.filter((e) => e.type === 'found' && e.id === hostId)[2], 3000, 'open=false found');
  assert.equal(found3.open, false);
  assert.equal(found3.players, 4);

  // host stops -> after expireMs without replies the entries are lost
  const stopAt = Date.now();
  await host.hostStop();
  const lost = await waitFor(() => devs.find((e) => e.type === 'lost' && e.id === hostId), 3000, 'lost event');
  assert.equal(lost.id, hostId);
  const dt = Date.now() - stopAt;
  assert.ok(dt >= 400 && dt < 2500, `lost after ~expireMs (${dt}ms)`);
  await waitFor(() => disc.disc.entries.size === 0, 1500, 'all entries expired');
  // no further found events after loss
  const nFound = devs.filter((e) => e.type === 'found').length;
  await sleep(350);
  assert.equal(devs.filter((e) => e.type === 'found').length, nFound);
  // discoverStop clears and stops
  assert.equal(disc.discoverStop(), true);
  assert.equal(disc.isDiscovering(), false);
  assert.equal(disc.discoverStop(), false);
  void before;
});

test('relay: discovery entry expires when a host simply disappears; discoverStop clears entries; stopAll shuts everything down', async (t) => {
  const host = newHost();
  const disc = new LanRelay({ discoverPort: 0, discoverIntervalMs: 100, expireMs: 450 });
  const host2 = newHost();
  const disc2 = new LanRelay({ discoverPort: 0, discoverIntervalMs: 100, expireMs: 5000 });
  const h3 = newHost();
  const guest = new LanRelay({ udpPort: 0 });
  let h4 = null;
  const cleanups = [() => disc.discoverStop(), () => disc2.discoverStop(), () => host.stopAll(), () => host2.stopAll(), () => h3.stopAll(), () => guest.stopAll(), () => { if (h4) h4.stopAll(); }];
  t.after(() => { for (const fn of cleanups) { try { fn(); } catch (_) {} } });
  const devs = collect(disc);

  const r = await host.hostStart({ name: 'Vanishing' });
  disc.discoverPort = host.udpPortBound;
  disc.discoverStart();
  const found = await waitFor(() => devs.find((e) => e.type === 'found'), 4000, 'found');
  assert.equal(found.port, r.port);
  // kill the host => replies stop => lost
  await host.hostStop();
  const lost = await waitFor(() => devs.find((e) => e.type === 'lost'), 3000, 'lost after vanishing');
  assert.equal(lost.id, found.id);
  disc.discoverStop();

  // second discoverer: discoverStop clears the entry list immediately
  const r2 = await host2.hostStart({ name: 'Again' });
  disc2.discoverPort = host2.udpPortBound;
  const devs2 = collect(disc2);
  disc2.discoverStart();
  await waitFor(() => devs2.find((e) => e.type === 'found'), 4000, 'found 2');
  assert.ok(disc2.disc.entries.size >= 1, 'discoverer tracks at least the LAN entry');
  disc2.discoverStop();
  assert.equal(disc2.disc, null);
  const n = devs2.length;
  await sleep(250);
  assert.equal(devs2.length, n, 'no events after discoverStop');

  // stopAll: host + discoverer + client all closed
  const r3 = await h3.hostStart({ name: 'All' });
  const gevs = collect(guest);
  const jr = await guest.join({ host: '127.0.0.1', port: r3.port });
  assert.equal(jr.ok, true);
  h3.discoverStart();
  assert.equal(h3.isHosting(), true);
  assert.equal(guest.isJoined(), true);
  h3.stopAll();
  guest.stopAll();
  assert.equal(h3.isHosting(), false);
  assert.equal(h3.isDiscovering(), false);
  assert.equal(guest.isJoined(), false);
  await sleep(120);
  // port is released again: a fresh host can bind the same port
  h4 = new LanRelay({ tcpPortStart: 0, udpPort: 0 });
  const r4 = await h4.hostStart({ name: 'Rebind', port: r3.port });
  assert.equal(r4.ok, true);
  assert.equal(r4.port, r3.port);
  await h4.hostStop();
  const jr2 = await guest.join({ host: '127.0.0.1', port: r3.port });
  assert.equal(jr2.ok, false);
  void gevs;
});
