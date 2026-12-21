// HiveControl – core: API client, global state, formatting helpers
const { reactive } = Vue;

export const state = reactive({
  ready: false,
  needsSetup: false,
  authed: false,
  user: null,
  sites: [],
  siteId: localStorage.getItem('hc.site') || null,
  devices: [],
  discovered: [],
  scan: {},
  passive: {},
  jobs: [],
  toasts: [],
  theme: localStorage.getItem('hc.theme') || 'auto',
  route: { name: 'dashboard', params: {} },
  drawerDevice: null,
  drawerTab: null,
  settings: null,
});

// ------------------------------------------------------------------ api
export class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export async function api(method, path, body) {
  const opts = { method, headers: {}, credentials: 'same-origin' };
  if (body !== undefined) {
    opts.headers['content-type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(path, opts);
  } catch (e) {
    throw new ApiError(0, 'Controller nicht erreichbar');
  }
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('json') ? await res.json() : await res.text();
  if (res.status === 401 && !path.startsWith('/api/auth/login')) {
    state.authed = false;
  }
  if (!res.ok) {
    let msg = (data && data.detail) || res.statusText || 'Fehler';
    if (Array.isArray(msg)) msg = msg.map(m => m.msg || m).join('; ');
    throw new ApiError(res.status, msg);
  }
  return data;
}
export const get = p => api('GET', p);
export const post = (p, b = {}) => api('POST', p, b);
export const put = (p, b = {}) => api('PUT', p, b);
export const del = p => api('DELETE', p);

// ------------------------------------------------------------------ toasts
let toastId = 1;
export function toast(kind, title, msg = '', timeout = 4500) {
  const t = { id: toastId++, kind, title, msg };
  state.toasts.push(t);
  if (timeout) setTimeout(() => dismiss(t.id), timeout);
  return t.id;
}
export function dismiss(id) {
  const i = state.toasts.findIndex(t => t.id === id);
  if (i >= 0) state.toasts.splice(i, 1);
}
export function toastError(e, title = 'Fehler') { toast('error', title, e && e.message ? e.message : String(e), 7000); }

// ------------------------------------------------------------------ jobs
const watchedJobs = new Map();
export function watchJob(job, { quiet = false } = {}) {
  if (!job || !job.id || watchedJobs.has(job.id)) return;
  const tid = quiet ? null : toast('job', job.title, '', 0);
  watchedJobs.set(job.id, tid);
  const tick = async () => {
    try {
      const j = await get(`/api/jobs/${job.id}`);
      const t = state.toasts.find(x => x.id === tid);
      if (t) t.msg = j.total ? `${j.done} von ${j.total}` : '';
      if (j.status === 'running') return setTimeout(tick, 1200);
      watchedJobs.delete(job.id);
      if (tid) dismiss(tid);
      const devs = Object.values(j.devices || {});
      const bad = devs.filter(d => d.status !== 'ok');
      if (j.status === 'done') {
        if (!quiet || devs.length) toast('ok', j.title, devs.length ? `${devs.length} ${devs.length === 1 ? 'Gerät' : 'Geräte'} aktualisiert` : (j.log.at(-1)?.msg || 'Fertig'));
      } else {
        const msg = bad.map(d => `${d.name}: ${d.message || d.status}`).join('\n') || (j.log.at(-1)?.msg || 'Fehlgeschlagen');
        toast('error', j.title, msg, 12000);
      }
      refreshDevices();
    } catch (e) {
      watchedJobs.delete(job.id);
      if (tid) dismiss(tid);
    }
  };
  setTimeout(tick, 800);
}

// ------------------------------------------------------------------ data refresh
export async function refreshSites() {
  const r = await get('/api/sites');
  state.sites = r.sites;
  if (!state.siteId || !r.sites.find(s => s.id === state.siteId)) {
    state.siteId = r.current || (r.sites[0] && r.sites[0].id) || null;
  }
}
export async function refreshDevices() {
  if (!state.siteId) return;
  const r = await get(`/api/devices?site_id=${state.siteId}`);
  state.devices = r.devices;
}
export async function refreshDiscovery() {
  const r = await get('/api/discovery');
  state.discovered = r.devices;
  state.scan = r.scan;
  state.passive = { ...r.passive, networks: r.networks, networks_isolated: r.networks_isolated };
}
export function setSite(id) {
  state.siteId = id;
  localStorage.setItem('hc.site', id);
  state.devices = [];
  refreshDevices();
}
export function currentSite() { return state.sites.find(s => s.id === state.siteId) || null; }

let pollTimer = null;
export function startPolling() {
  if (pollTimer) return;
  const loop = async () => {
    if (state.authed) {
      try { await Promise.all([refreshDevices(), refreshDiscovery(), refreshSites()]); } catch (e) { /* ignore */ }
    }
    pollTimer = setTimeout(loop, document.hidden ? 15000 : 5000);
  };
  loop();
}

// ------------------------------------------------------------------ theme
export function applyTheme() {
  const t = state.theme === 'auto'
    ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
    : state.theme;
  document.documentElement.dataset.theme = t;
  document.querySelector('meta[name="theme-color"]').content = t === 'dark' ? '#0b0b0d' : '#f5f5f7';
}
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
export function setTheme(t) { state.theme = t; localStorage.setItem('hc.theme', t); applyTheme(); }

// ------------------------------------------------------------------ router (hash based)
export function navigate(name, params = {}) {
  const q = Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
  location.hash = `#/${name}${q ? '?' + q : ''}`;
}
export function parseHash() {
  const h = location.hash.replace(/^#\/?/, '');
  const [name, qs] = h.split('?');
  const params = {};
  (qs || '').split('&').filter(Boolean).forEach(kv => { const [k, v] = kv.split('='); params[k] = decodeURIComponent(v || ''); });
  if (name === 'mesh' || name === 'clients') return location.replace(`#/network?tab=${name}`);    // links from before 1.3
  state.route = { name: name || 'dashboard', params };
}
window.addEventListener('hashchange', parseHash);

// ------------------------------------------------------------------ back button closes sheets
// One extra history entry exists while any sheet is open; going back closes the topmost one.
const sheets = [];
let leaving = false;
export function openSheet(close) {
  sheets.push(close);
  if (!leaving && !history.state?.sheet) history.pushState({ sheet: true }, '');
  return () => {
    const i = sheets.indexOf(close);
    if (i >= 0) sheets.splice(i, 1);
    // wait a moment: one sheet is often replaced by the next one
    setTimeout(() => { if (!sheets.length && !leaving && history.state?.sheet) { leaving = true; history.back(); } }, 0);
  };
}
window.addEventListener('popstate', () => {
  if (leaving) { leaving = false; if (sheets.length) history.pushState({ sheet: true }, ''); return; }
  if (!sheets.length || history.state?.sheet) return;
  sheets.pop()();
  if (sheets.length) history.pushState({ sheet: true }, '');
});

// ------------------------------------------------------------------ install as app
export const install = reactive({
  standalone: window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true,
  prompt: null,
});
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); install.prompt = Vue.markRaw(e); });
window.addEventListener('appinstalled', () => { install.prompt = null; install.standalone = true; });

// ------------------------------------------------------------------ formatting
// the AP a radio MAC belongs to: every AP owns the 64 addresses from its base MAC on
export function apByMac(mac) {
  const num = m => parseInt((m || '').replace(/:/g, ''), 16);
  return state.devices.find(d => d.mac && num(mac) - num(d.mac) >= 0 && num(mac) - num(d.mac) < 64);
}
export function fmtUptime(s) {
  if (s == null) return '–';
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  if (d) return `${d} T ${h} Std`;
  if (h) return `${h} Std ${m} Min`;
  return `${m} Min`;
}
export function fmtAgo(ts) {
  if (!ts) return '–';
  const s = Math.max(0, Date.now() / 1000 - ts);
  if (s < 10) return 'gerade eben';
  if (s < 60) return `vor ${Math.round(s)} s`;
  if (s < 3600) return `vor ${Math.round(s / 60)} min`;
  if (s < 86400) return `vor ${Math.round(s / 3600)} Std`;
  return new Date(ts * 1000).toLocaleDateString('de-DE');
}
export function fmtTime(ts) {
  if (!ts) return '–';
  return new Date(ts * 1000).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}
export function fmtDateTime(ts) {
  if (!ts) return '–';
  return new Date(ts * 1000).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}
export function fmtRate(v) {
  if (v == null) return '–';
  return v >= 1000 ? `${(v / 1000).toFixed(1)} Gbit/s` : `${Math.round(v)} Mbit/s`;
}
export function signalQuality(rssi) {
  if (rssi == null) return { q: 0, label: 'Unbekannt', cls: '' };
  if (rssi >= -60) return { q: 4, label: 'Exzellent', cls: 'green' };
  if (rssi >= -67) return { q: 3, label: 'Gut', cls: 'green' };
  if (rssi >= -75) return { q: 2, label: 'Mittel', cls: 'orange' };
  return { q: 1, label: 'Schwach', cls: 'red' };
}
export const STATE_LABEL = {
  online: ['Online', 'green'], connecting: ['Verbinde …', 'blue'], offline: ['Offline', 'red'],
  auth_error: ['Anmeldung fehlgeschlagen', 'red'], pending: ['Warte auf Daten', 'orange'],
  unassigned: ['Keine Hardware', 'orange'], stopped: ['Gestoppt', ''],
};
export function stateLabel(s) { return (STATE_LABEL[s] || [s, ''])[0]; }
export function stateColor(s) { return (STATE_LABEL[s] || [s, ''])[1]; }
export const SECURITY_LABEL = { wpa2: 'WPA2', wpa3: 'WPA3', wpa2wpa3: 'WPA2/WPA3', open: 'Offen' };
export const BANDS_LABEL = { both: '2,4 + 5 GHz', '2.4': '2,4 GHz', '5': '5 GHz' };
export const RADIO_BAND_LABEL = { '2.4': '2,4 GHz', '5': '5 GHz' };

export function genPassword(n = 14) {
  const a = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const arr = new Uint32Array(n); crypto.getRandomValues(arr);
  return Array.from(arr, x => a[x % a.length]).join('');
}
export function copyText(t) {
  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(t).then(() => toast('ok', 'Kopiert', '', 1600));
  } else {
    const ta = document.createElement('textarea'); ta.value = t; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); toast('ok', 'Kopiert', '', 1600); } catch (e) { /* ignore */ }
    ta.remove();
  }
}
export function download(name, text, type = 'application/x-yaml') {
  const blob = new Blob([text], { type });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
