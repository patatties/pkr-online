// lan_relay.cjs — LAN transport for PKR (design.md §13).
// CommonJS, plain Node only (net/dgram/os) — NO electron imports so it can be
// required and unit-tested with `node --test`.
//
// Wire format: newline-delimited JSON over TCP (max ~256 KB per line).
// Host:   TCP server on the first free port in 41999..42009 (or {port}),
//         UDP responder on 41998 answering {"t":"PKR_DISCOVER"} with
//         {magic:'PKR-LAN', name, port, variant, maxSeats, humans, players, open}.
// Client: UDP broadcast discovery to 255.255.255.255 + 127.0.0.1 every ~1.5 s
//         (entries expire after ~5 s), and TCP join.
//
// Events delivered to listeners (cb registered with on(cb)):
//   {type:'client', clientId, address}          host: a client connected
//   {type:'clientGone', clientId}               host: a client disconnected
//   {type:'message', clientId, data}            host: parsed JSON from a client
//   {type:'message', from:'host', data}         client: parsed JSON from the host
//   {type:'found', id, name, host, port, variant, maxSeats, humans, players, open}
//   {type:'lost', id}                           discovery entry expired / host gone
//   {type:'open'}                               client TCP connected
//   {type:'closed', reason}                     client TCP closed (not on explicit leave())
//   {type:'error', error, where}                malformed JSON, size guard, socket errors

'use strict';

const net = require('net');
const dgram = require('dgram');
const os = require('os');

const DEFAULT_TCP_PORT_START = 41999;
const DEFAULT_TCP_PORT_END = 42009;
const DEFAULT_UDP_PORT = 41998;
const PROTOCOL_MAGIC = 'PKR-LAN';
const DISCOVER_MSG = 'PKR_DISCOVER';
const MAX_LINE_BYTES = 256 * 1024;
const DISCOVER_INTERVAL_MS = 1500;
const DISCOVER_EXPIRE_MS = 5000;
const JOIN_TIMEOUT_MS = 6000;
const INFO_KEYS = ['name', 'variant', 'maxSeats', 'humans', 'players', 'open'];

function safeJsonParse(line) {
  try {
    return { ok: true, value: JSON.parse(line) };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : 'invalid JSON' };
  }
}

function toLine(obj) {
  return JSON.stringify(obj) + '\n';
}

class LanRelay {
  /**
   * @param {object} [opts]
   * @param {number} [opts.tcpPortStart=41999]
   * @param {number} [opts.tcpPortEnd=42009]
   * @param {number} [opts.udpPort=41998]          host responder port (0 = ephemeral, see udpPortBound)
   * @param {number} [opts.discoverPort]           UDP port the discoverer queries (default = udpPort)
   * @param {number} [opts.discoverIntervalMs=1500]
   * @param {number} [opts.expireMs=5000]
   */
  constructor(opts = {}) {
    this.tcpPortStart = Number.isFinite(opts.tcpPortStart) ? opts.tcpPortStart : DEFAULT_TCP_PORT_START;
    this.tcpPortEnd = Number.isFinite(opts.tcpPortEnd) ? opts.tcpPortEnd : DEFAULT_TCP_PORT_END;
    if (this.tcpPortEnd < this.tcpPortStart) this.tcpPortEnd = this.tcpPortStart;
    this.udpPort = Number.isFinite(opts.udpPort) ? opts.udpPort : DEFAULT_UDP_PORT;
    this.discoverPort = Number.isFinite(opts.discoverPort) ? opts.discoverPort : this.udpPort;
    this.discoverIntervalMs = Number.isFinite(opts.discoverIntervalMs) && opts.discoverIntervalMs > 0 ? opts.discoverIntervalMs : DISCOVER_INTERVAL_MS;
    this.expireMs = Number.isFinite(opts.expireMs) && opts.expireMs > 0 ? opts.expireMs : DISCOVER_EXPIRE_MS;

    this._listeners = [];
    this.host = null; // { name, port, server, clients:Map, udp, udpPort, info, stopping, nextId }
    this.disc = null; // { socket, interval, expiryTimer, entries:Map, port }
    this.cli = null; // { socket, buffer, connected, leaving, reason }
    this._pendingInfo = {};
    this.udpPortBound = 0; // actual UDP responder port when udpPort=0 (ephemeral)
  }

  // ------------------------------------------------------------------ events

  /** Register an event callback. Returns an unsubscribe function. */
  on(cb) {
    if (typeof cb !== 'function') return () => {};
    this._listeners.push(cb);
    return () => this.off(cb);
  }

  off(cb) {
    const i = this._listeners.indexOf(cb);
    if (i >= 0) this._listeners.splice(i, 1);
  }

  _emit(ev) {
    const list = this._listeners.slice();
    for (const cb of list) {
      try {
        cb(ev);
      } catch (_) {
        /* listener errors must never break the transport */
      }
    }
  }

  // ------------------------------------------------------------------ helpers

  /** IPv4 addresses of this machine (non-internal). */
  localIps() {
    const out = [];
    try {
      const ifs = os.networkInterfaces();
      for (const name of Object.keys(ifs)) {
        for (const a of ifs[name] || []) {
          if (a && a.family === 'IPv4' && !a.internal && a.address && !out.includes(a.address)) out.push(a.address);
        }
      }
    } catch (_) {}
    return out;
  }

  isHosting() {
    return !!this.host;
  }

  isDiscovering() {
    return !!this.disc;
  }

  isJoined() {
    return !!(this.cli && this.cli.connected);
  }

  /** Info payload the host answers to discovery queries. */
  hostInfo() {
    const host = this.host;
    const info = host ? host.info : this._pendingInfo || {};
    const name = info.name !== undefined && info.name !== null && info.name !== '' ? info.name : host ? host.name : '';
    return {
      magic: PROTOCOL_MAGIC,
      name: String(name || ''),
      port: host ? host.port : 0,
      variant: typeof info.variant === 'string' ? info.variant : '',
      maxSeats: Number.isFinite(info.maxSeats) ? info.maxSeats : 0,
      humans: Number.isFinite(info.humans) ? info.humans : 1,
      players: Number.isFinite(info.players) ? info.players : 1,
      open: info.open !== undefined ? !!info.open : true,
    };
  }

  // ------------------------------------------------------------------ host

  /**
   * Start hosting: TCP server (first free port in range, or opts.port) + UDP
   * discovery responder. Resolves {ok, port, error?}.
   */
  async hostStart(opts = {}) {
    const o = opts || {};
    const name = typeof o.name === 'string' && o.name ? o.name : 'PKR Table';
    const reqRaw = Number(o.port);
    const reqPort = Number.isFinite(reqRaw) && reqRaw > 0 ? Math.floor(reqRaw) : null;
    await this.hostStop();

    const ports = [];
    if (reqPort !== null) ports.push(reqPort);
    else for (let p = this.tcpPortStart; p <= this.tcpPortEnd; p++) ports.push(p);

    let lastErr = null;
    for (const p of ports) {
      const server = net.createServer({ allowHalfOpen: false });
      try {
        const bound = await listenTcp(server, p);
        const host = {
          name,
          port: bound,
          server,
          clients: new Map(),
          udp: null,
          udpPort: 0,
          info: { ...this._pendingInfo },
          stopping: false,
          nextId: 1,
        };
        this.host = host;
        server.on('connection', (sock) => this._onHostConnection(sock));
        server.on('error', (e) => this._emit({ type: 'error', error: String((e && e.message) || e), where: 'host-server' }));
        await this._startHostUdp();
        return { ok: true, port: bound };
      } catch (e) {
        lastErr = e;
        try { server.close(); } catch (_) {}
        const code = e && e.code;
        if (reqPort !== null || (code !== 'EADDRINUSE' && code !== 'EACCES')) break;
      }
    }
    return { ok: false, error: String((lastErr && lastErr.message) || 'no free port') };
  }

  _startHostUdp() {
    const host = this.host;
    return new Promise((resolve) => {
      let udp;
      try {
        udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      } catch (e) {
        this._emit({ type: 'error', error: String((e && e.message) || e), where: 'host-udp' });
        resolve();
        return;
      }
      let done = false;
      const finish = () => {
        if (!done) {
          done = true;
          resolve();
        }
      };
      udp.on('error', (e) => {
        this._emit({ type: 'error', error: String((e && e.message) || e), where: 'host-udp' });
        if (this.host === host) {
          if (host.udp === udp) {
            host.udp = null;
            host.udpPort = 0;
          }
        }
        try { udp.close(); } catch (_) {}
        finish();
      });
      udp.on('message', (msg, rinfo) => {
        if (this.host !== host) return;
        const parsed = safeJsonParse(msg.toString('utf8'));
        if (!parsed.ok || !parsed.value || parsed.value.t !== DISCOVER_MSG) return;
        try {
          const buf = Buffer.from(JSON.stringify(this.hostInfo()), 'utf8');
          udp.send(buf, 0, buf.length, rinfo.port, rinfo.address, () => {});
        } catch (_) {}
      });
      try {
        udp.bind(this.udpPort, () => {
          if (this.host === host) {
            host.udp = udp;
            try { host.udpPort = udp.address().port; } catch (_) { host.udpPort = this.udpPort; }
            this.udpPortBound = host.udpPort;
          } else {
            try { udp.close(); } catch (_) {}
          }
          finish();
        });
      } catch (e) {
        this._emit({ type: 'error', error: String((e && e.message) || e), where: 'host-udp' });
        finish();
      }
    });
  }

  /** Update the discovery info (name, variant, maxSeats, humans, players, open). */
  hostSetInfo(info) {
    const src = info && typeof info === 'object' ? info : {};
    const picked = {};
    for (const k of INFO_KEYS) if (src[k] !== undefined) picked[k] = src[k];
    if (this.host) Object.assign(this.host.info, picked);
    else this._pendingInfo = { ...this._pendingInfo, ...picked };
    return true;
  }

  hostSend(clientId, obj) {
    if (!this.host) return false;
    const c = this.host.clients.get(clientId);
    if (!c) return false;
    return writeLine(c.socket, obj);
  }

  /** Send obj to every connected client. Returns the number of clients written. */
  hostBroadcast(obj) {
    if (!this.host) return 0;
    let n = 0;
    for (const c of this.host.clients.values()) {
      if (writeLine(c.socket, obj)) n++;
    }
    return n;
  }

  /** Connected clients [{clientId, address}]. */
  hostClientList() {
    if (!this.host) return [];
    return Array.from(this.host.clients.values()).map((c) => ({ clientId: c.id, address: c.address }));
  }

  /** Stop hosting (TCP server, clients, UDP responder). */
  async hostStop() {
    const host = this.host;
    if (!host) return false;
    host.stopping = true;
    this.host = null;
    for (const c of host.clients.values()) {
      try { c.socket.destroy(); } catch (_) {}
    }
    host.clients.clear();
    try { host.server.close(); } catch (_) {}
    if (host.udp) {
      try { host.udp.close(); } catch (_) {}
      host.udp = null;
    }
    return true;
  }

  _onHostConnection(sock) {
    const host = this.host;
    if (!host) {
      try { sock.destroy(); } catch (_) {}
      return;
    }
    const id = 'c' + host.nextId++;
    const c = { id, socket: sock, address: normalizeAddress(sock.remoteAddress), buffer: '' };
    host.clients.set(id, c);
    try { sock.setEncoding('utf8'); } catch (_) {}
    try { sock.setNoDelay(true); } catch (_) {}
    sock.on('data', (chunk) => this._onHostData(c, chunk));
    sock.on('error', (e) => {
      if (this.host === host) this._emit({ type: 'error', error: String((e && e.message) || e), where: 'host-client', clientId: id });
    });
    sock.on('close', () => {
      if (this.host !== host) return;
      if (host.clients.get(id) === c) {
        host.clients.delete(id);
        if (!host.stopping) this._emit({ type: 'clientGone', clientId: id });
      }
    });
    this._emit({ type: 'client', clientId: id, address: c.address });
  }

  _onHostData(c, chunk) {
    const host = this.host;
    if (!host) return;
    c.buffer += chunk;
    let idx;
    while ((idx = c.buffer.indexOf('\n')) >= 0) {
      const raw = c.buffer.slice(0, idx).replace(/\r$/, '');
      c.buffer = c.buffer.slice(idx + 1);
      if (!raw.trim()) continue;
      if (raw.length > MAX_LINE_BYTES) {
        this._emit({ type: 'error', error: 'message too large', where: 'host-parse', clientId: c.id });
        continue;
      }
      const parsed = safeJsonParse(raw);
      if (!parsed.ok) {
        this._emit({ type: 'error', error: 'malformed JSON: ' + parsed.error, where: 'host-parse', clientId: c.id });
        continue;
      }
      this._emit({ type: 'message', clientId: c.id, data: parsed.value });
    }
    if (c.buffer.length > MAX_LINE_BYTES) {
      c.buffer = '';
      this._emit({ type: 'error', error: 'message too large', where: 'host-parse', clientId: c.id });
      try { c.socket.destroy(); } catch (_) {}
    }
  }

  // ------------------------------------------------------------------ discovery

  /**
   * Start UDP discovery: broadcasts {"t":"PKR_DISCOVER"} to 255.255.255.255
   * and 127.0.0.1 every ~1.5 s; emits 'found' / 'lost'.
   */
  discoverStart() {
    if (this.disc) return true;
    const port = this.discoverPort !== undefined ? this.discoverPort : this.udpPort;
    let socket;
    try {
      socket = dgram.createSocket({ type: 'udp4' });
    } catch (e) {
      this._emit({ type: 'error', error: String((e && e.message) || e), where: 'discover' });
      return false;
    }
    const disc = { socket, interval: null, expiryTimer: null, entries: new Map(), port };
    this.disc = disc;
    socket.on('error', (e) => {
      this._emit({ type: 'error', error: String((e && e.message) || e), where: 'discover' });
      try { socket.close(); } catch (_) {}
      if (this.disc === disc) this._stopDiscTimers(disc);
    });
    socket.on('message', (msg, rinfo) => {
      if (this.disc !== disc) return;
      this._onDiscoverMessage(disc, msg, rinfo);
    });
    try {
      socket.bind(0, () => {
        if (this.disc !== disc) return;
        try { socket.setBroadcast(true); } catch (_) {}
        this._sendDiscoverQuery(disc);
      });
    } catch (e) {
      this._emit({ type: 'error', error: String((e && e.message) || e), where: 'discover' });
    }
    disc.interval = setInterval(() => this._sendDiscoverQuery(disc), this.discoverIntervalMs);
    if (disc.interval.unref) disc.interval.unref();
    const tick = Math.max(50, Math.min(500, Math.floor(this.expireMs / 2)));
    disc.expiryTimer = setInterval(() => this._expireDisc(disc), tick);
    if (disc.expiryTimer.unref) disc.expiryTimer.unref();
    return true;
  }

  _sendDiscoverQuery(disc) {
    if (this.disc !== disc) return;
    const buf = Buffer.from(JSON.stringify({ t: DISCOVER_MSG }), 'utf8');
    for (const addr of ['255.255.255.255', '127.0.0.1']) {
      try {
        disc.socket.send(buf, 0, buf.length, disc.port, addr, () => {});
      } catch (_) {}
    }
  }

  _onDiscoverMessage(disc, msg, rinfo) {
    const parsed = safeJsonParse(msg.toString('utf8'));
    if (!parsed.ok) return;
    const o = parsed.value;
    if (!o || typeof o !== 'object' || o.magic !== PROTOCOL_MAGIC) return;
    const port = Number(o.port);
    if (!Number.isFinite(port) || port <= 0) return;
    const address = normalizeAddress(rinfo.address);
    const id = `${address}:${port}`;
    const entry = {
      id,
      name: typeof o.name === 'string' ? o.name : '',
      host: address,
      port,
      variant: typeof o.variant === 'string' ? o.variant : '',
      maxSeats: Number.isFinite(Number(o.maxSeats)) ? Number(o.maxSeats) : 0,
      humans: Number.isFinite(Number(o.humans)) ? Number(o.humans) : 0,
      players: Number.isFinite(Number(o.players)) ? Number(o.players) : 0,
      open: o.open === undefined ? true : !!o.open,
      lastSeen: Date.now(),
    };
    const prev = disc.entries.get(id);
    disc.entries.set(id, entry);
    const changed = !prev || INFO_KEYS.some((k) => prev[k] !== entry[k]) || prev.port !== entry.port || prev.host !== entry.host;
    if (changed) {
      this._emit({
        type: 'found', id: entry.id, name: entry.name, host: entry.host, port: entry.port,
        variant: entry.variant, maxSeats: entry.maxSeats, humans: entry.humans, players: entry.players, open: entry.open,
      });
    }
  }

  _expireDisc(disc) {
    if (this.disc !== disc) return;
    const now = Date.now();
    for (const [id, entry] of disc.entries) {
      if (now - entry.lastSeen > this.expireMs) {
        disc.entries.delete(id);
        this._emit({ type: 'lost', id });
      }
    }
  }

  _stopDiscTimers(disc) {
    if (disc.interval) clearInterval(disc.interval);
    if (disc.expiryTimer) clearInterval(disc.expiryTimer);
    disc.interval = null;
    disc.expiryTimer = null;
  }

  /** Stop discovery and clear all found entries. */
  discoverStop() {
    const disc = this.disc;
    if (!disc) return false;
    this.disc = null;
    this._stopDiscTimers(disc);
    try { disc.socket.close(); } catch (_) {}
    disc.entries.clear();
    return true;
  }

  // ------------------------------------------------------------------ client (guest)

  /**
   * Connect to a host over TCP. Resolves {ok, error?}; emits 'open' on connect,
   * then 'message' {from:'host', data} and 'closed' {reason}.
   */
  join(opts = {}) {
    const o = opts || {};
    const host = typeof o.host === 'string' && o.host ? o.host : '127.0.0.1';
    let port = Number(o.port);
    if (!Number.isFinite(port) || port <= 0) port = this.tcpPortStart;
    this.leave();

    return new Promise((resolve) => {
      let settled = false;
      const sock = net.createConnection({ host, port });
      const cli = { socket: sock, buffer: '', connected: false, leaving: false, reason: '', error: null };
      this.cli = cli;
      const done = (res) => {
        if (!settled) {
          settled = true;
          resolve(res);
        }
      };
      const timer = setTimeout(() => {
        cli.reason = 'connect timeout';
        try { sock.destroy(); } catch (_) {}
        if (this.cli === cli) this.cli = null;
        this._emit({ type: 'error', error: 'connect timeout', where: 'join' });
        done({ ok: false, error: 'connect timeout' });
      }, JOIN_TIMEOUT_MS);
      if (timer.unref) timer.unref();

      try { sock.setEncoding('utf8'); } catch (_) {}
      try { sock.setNoDelay(true); } catch (_) {}

      sock.on('connect', () => {
        clearTimeout(timer);
        cli.connected = true;
        this._emit({ type: 'open' });
        done({ ok: true });
      });
      sock.on('data', (chunk) => this._onClientData(cli, chunk));
      sock.on('error', (e) => {
        clearTimeout(timer);
        const msg = String((e && e.message) || e);
        cli.error = msg;
        cli.reason = msg;
        if (!cli.connected) {
          if (this.cli === cli) this.cli = null;
          this._emit({ type: 'error', error: msg, where: 'join' });
          done({ ok: false, error: msg });
        } else if (!cli.leaving) {
          this._emit({ type: 'error', error: msg, where: 'client' });
        }
      });
      sock.on('close', () => {
        clearTimeout(timer);
        if (this.cli === cli) this.cli = null;
        if (!cli.connected) {
          done({ ok: false, error: cli.error || 'connection closed' });
          return;
        }
        if (!cli.leaving) this._emit({ type: 'closed', reason: cli.reason || 'disconnected' });
      });
    });
  }

  _onClientData(cli, chunk) {
    if (this.cli !== cli) return;
    cli.buffer += chunk;
    let idx;
    while ((idx = cli.buffer.indexOf('\n')) >= 0) {
      const raw = cli.buffer.slice(0, idx).replace(/\r$/, '');
      cli.buffer = cli.buffer.slice(idx + 1);
      if (!raw.trim()) continue;
      if (raw.length > MAX_LINE_BYTES) {
        this._emit({ type: 'error', error: 'message too large', where: 'parse' });
        continue;
      }
      const parsed = safeJsonParse(raw);
      if (!parsed.ok) {
        this._emit({ type: 'error', error: 'malformed JSON: ' + parsed.error, where: 'parse' });
        continue;
      }
      this._emit({ type: 'message', from: 'host', data: parsed.value });
    }
    if (cli.buffer.length > MAX_LINE_BYTES) {
      cli.buffer = '';
      cli.reason = 'message too large';
      this._emit({ type: 'error', error: 'message too large', where: 'parse' });
      try { cli.socket.destroy(); } catch (_) {}
    }
  }

  /** Send obj to the host (newline-delimited JSON). */
  send(obj) {
    if (!this.cli || !this.cli.connected) return false;
    return writeLine(this.cli.socket, obj);
  }

  /** Disconnect from the host (does not emit 'closed'). */
  leave() {
    const cli = this.cli;
    if (!cli) return false;
    cli.leaving = true;
    this.cli = null;
    try { cli.socket.destroy(); } catch (_) {}
    return true;
  }

  /** Stop everything (host, discovery, client). Call on app quit. */
  stopAll() {
    try { this.discoverStop(); } catch (_) {}
    try { this.leave(); } catch (_) {}
    try { this.hostStop(); } catch (_) {}
    return true;
  }
}

// ---------------------------------------------------------------------- utils

function normalizeAddress(addr) {
  const s = String(addr || '');
  if (s.startsWith('::ffff:')) return s.slice(7);
  return s;
}

function writeLine(socket, obj) {
  if (!socket || socket.destroyed || !socket.writable) return false;
  let line;
  try {
    line = toLine(obj);
  } catch (_) {
    return false;
  }
  try {
    socket.write(line);
    return true;
  } catch (_) {
    return false;
  }
}

function listenTcp(server, port) {
  return new Promise((resolve, reject) => {
    const onErr = (e) => {
      server.removeListener('listening', onOk);
      reject(e);
    };
    const onOk = () => {
      server.removeListener('error', onErr);
      let bound = port;
      try { bound = server.address().port; } catch (_) {}
      resolve(bound);
    };
    server.once('error', onErr);
    server.once('listening', onOk);
    try {
      server.listen(port, '0.0.0.0');
    } catch (e) {
      server.removeListener('error', onErr);
      server.removeListener('listening', onOk);
      reject(e);
    }
  });
}

module.exports = {
  LanRelay,
  DEFAULT_TCP_PORT_START,
  DEFAULT_TCP_PORT_END,
  DEFAULT_UDP_PORT,
  PROTOCOL_MAGIC,
  DISCOVER_MSG,
  MAX_LINE_BYTES,
  DISCOVER_INTERVAL_MS,
  DISCOVER_EXPIRE_MS,
};
