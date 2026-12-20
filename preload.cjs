// PKR — preload bridge (contextIsolation on; renderer gets window.pkrAPI only)
const { contextBridge, ipcRenderer } = require('electron');

// LAN events from the main process (lan_relay.cjs) are fanned out to every
// callback registered through pkrAPI.lan.on(cb). cb receives {type, ...}.
const lanCallbacks = new Set();
ipcRenderer.on('lan:event', (_e, ev) => {
  for (const cb of Array.from(lanCallbacks)) {
    try { cb(ev); } catch (_) { /* UI callback errors must not break the bridge */ }
  }
});

// Update status events from the main process (self-update state changes).
const updateCallbacks = new Set();
ipcRenderer.on('update:status', (_e, st) => {
  for (const cb of Array.from(updateCallbacks)) {
    try { cb(st); } catch (_) { /* UI callback errors must not break the bridge */ }
  }
});

const api = {
  info: () => ipcRenderer.invoke('pkr:info'),
  read: (rel) => ipcRenderer.invoke('pkr:read', rel),
  write: (rel, text) => ipcRenderer.invoke('pkr:write', rel, text),
  append: (rel, text) => ipcRenderer.invoke('pkr:append', rel, text),
  delete: (rel) => ipcRenderer.invoke('pkr:delete', rel),
  report: (name, json) => ipcRenderer.invoke('pkr:report', name, json),
  log: (msg) => ipcRenderer.send('pkr:log', msg),
  capture: (name, opts) => ipcRenderer.invoke('pkr:capture', name, opts || {}),
  win: (action, data) => ipcRenderer.invoke('pkr:win', action || 'getMode', data || {}),
  quit: () => ipcRenderer.invoke('pkr:quit'),
  // ---- self-update (updater.cjs) ----
  update: {
    status: () => ipcRenderer.invoke('update:status'),
    checkNow: () => ipcRenderer.invoke('update:check'),
    onStatus: (cb) => {
      if (typeof cb !== 'function') return () => {};
      updateCallbacks.add(cb);
      return () => updateCallbacks.delete(cb);
    },
  },
  // ---- LAN play (design.md §13) ----
  // events: {type:'client'|'clientGone'|'message'|'found'|'lost'|'open'|'closed'|'error', ...}
  lan: {
    localIps: () => ipcRenderer.invoke('lan:localIps'),
    hostStart: (opts) => ipcRenderer.invoke('lan:hostStart', opts || {}),
    hostSetInfo: (info) => ipcRenderer.invoke('lan:hostSetInfo', info || {}),
    hostSend: (clientId, obj) => ipcRenderer.invoke('lan:hostSend', clientId, obj),
    hostBroadcast: (obj) => ipcRenderer.invoke('lan:hostBroadcast', obj),
    hostStop: () => ipcRenderer.invoke('lan:hostStop'),
    discoverStart: () => ipcRenderer.invoke('lan:discoverStart'),
    discoverStop: () => ipcRenderer.invoke('lan:discoverStop'),
    join: (opts) => ipcRenderer.invoke('lan:join', opts || {}),
    send: (obj) => ipcRenderer.invoke('lan:send', obj),
    leave: () => ipcRenderer.invoke('lan:leave'),
    on: (cb) => {
      if (typeof cb !== 'function') return () => {};
      lanCallbacks.add(cb);
      return () => lanCallbacks.delete(cb);
    },
  },
};

contextBridge.exposeInMainWorld('pkrAPI', api);
