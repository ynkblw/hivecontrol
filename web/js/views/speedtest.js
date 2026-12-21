import { state, get, post, navigate, fmtRate, RADIO_BAND_LABEL } from '../core.js';

const TICK = 500, WINDOW = 2000, SPAN = 60000;
const sleep = ms => new Promise(r => setTimeout(r, ms));
export const fmtSpeed = v => (v == null ? '–' : v.toLocaleString('de-DE', { maximumFractionDigits: v < 10 ? 1 : 0 }));

// ------------------------------------------------------------------ measurement
// Endless streams in both directions. The browser counts the download, the controller the upload.
class Runner {
  constructor(onTick, onError) {
    Object.assign(this, { onTick, onError, mode: 'both', mac: null, id: null, down: 0, samples: { down: [], up: [] }, info: null, active: false });
    // random data in a few megabytes, repeated for larger requests
    this.block = new Uint8Array(1 << 20);
    for (let i = 0; i < this.block.length; i += 65536) crypto.getRandomValues(this.block.subarray(i, i + 65536));
    this.maxPost = 16 << 20;
  }
  wants(dir) { return this.active && (this.mode === 'both' || this.mode === dir); }
  async start() {
    if (this.active) return;
    this.active = true;
    this.abort = new AbortController();
    const run = this.abort;
    try { this.id = (await post('/api/speedtest')).id; } catch (e) { this.active = false; if (run === this.abort) this.onError(e.message); return; }
    if (this.abort !== run || !this.active) return;
    this.samples = { down: [], up: [] };
    for (let i = 0; i < 2; i++) { this.downLoop(run); this.upLoop(run); }
    this.statusLoop(run);
  }
  stop() {
    if (!this.active) return;
    this.active = false;
    this.abort.abort();
    if (this.id) fetch(`/api/speedtest/${this.id}`, { method: 'DELETE', keepalive: true }).catch(() => {});
    this.id = null;
  }
  async downLoop(run) {
    while (!run.signal.aborted) {
      if (!this.wants('down')) { await sleep(200); continue; }
      const own = new AbortController(), end = () => own.abort();
      run.signal.addEventListener('abort', end);
      try {
        const res = await fetch(`/api/speedtest/${this.id}/down`, { signal: own.signal, cache: 'no-store' });
        if (!res.ok) throw new Error();
        const reader = res.body.getReader();
        while (this.wants('down')) {
          const { done, value } = await reader.read();
          if (done) break;
          this.down += value.length;
        }
      } catch (e) { if (!run.signal.aborted) await sleep(500); }
      own.abort(); run.signal.removeEventListener('abort', end);
    }
  }
  async upLoop(run) {
    let size = 1 << 18;
    while (!run.signal.aborted) {
      if (!this.wants('up')) { await sleep(200); continue; }
      const parts = [];
      for (let n = size; n > 0; n -= this.block.length) parts.push(n >= this.block.length ? this.block : this.block.subarray(0, n));
      const t0 = performance.now();
      try {
        const res = await fetch(`/api/speedtest/${this.id}/up`, { method: 'POST', body: new Blob(parts), signal: run.signal });
        if (res.status === 413) { this.maxPost = Math.max(size >> 1, 1 << 16); size = this.maxPost; continue; }   // limit of a reverse proxy
        if (!res.ok) throw new Error();
        // requests of about a second: long enough for full speed, short enough to react
        const dt = performance.now() - t0;
        if (dt < 700) size = Math.min(size * 2, this.maxPost); else if (dt > 2500) size = Math.max(size >> 1, 1 << 16);
      } catch (e) { if (!run.signal.aborted) await sleep(500); }
    }
  }
  async statusLoop(run) {
    let fails = 0;
    while (!run.signal.aborted) {
      const t0 = performance.now();
      try {
        const s = await get(`/api/speedtest/${this.id}${this.mac ? `?mac=${encodeURIComponent(this.mac)}` : ''}`);
        if (run.signal.aborted) return;
        fails = 0;
        this.samples.up.push([s.t * 1000, s.up_bytes]);
        if (s.client || !this.info?.client || t0 - this.seen > 10000) { this.info = s; if (s.client) this.seen = t0; }   // bridge short gaps while roaming
      } catch (e) {
        if (run.signal.aborted) return;
        if (e.status === 410) { this.stop(); this.start(); return; }        // expired while the phone slept
        if (e.status === 401) { this.stop(); return; }
        if (++fails === 6) this.onError('Keine Verbindung zu HiveControl');
      }
      this.samples.down.push([performance.now(), this.down]);
      this.onTick({ down: this.wants('down') ? this.rate('down') : null, up: this.wants('up') ? this.rate('up') : null, info: this.info });
      await sleep(Math.max(100, TICK - (performance.now() - t0)));
    }
  }
  rate(dir) {
    const s = this.samples[dir], last = s.at(-1);
    if (!last) return null;
    while (s.length > 2 && last[0] - s[1][0] >= WINDOW) s.shift();
    const dt = last[0] - s[0][0];
    return dt > 0 ? (last[1] - s[0][1]) * 8 / dt / 1000 : null;        // Mbit/s
  }
}

// ------------------------------------------------------------------ live chart
const SERIES = [{ key: 'down', label: 'Download' }, { key: 'up', label: 'Upload' }];

const LiveChart = {
  props: { points: Array },
  data() { return { hover: null, SERIES }; },
  computed: {
    now() { return this.points.at(-1)?.t || 0; },
    max() {
      const m = Math.max(10, ...this.points.flatMap(p => [p.down || 0, p.up || 0])) * 1.05, e = 10 ** Math.floor(Math.log10(m));
      return [1, 2, 4, 5, 10].map(f => f * e).find(v => v >= m);
    },
    lines() {
      return SERIES.map(s => {
        let d = '', pen = false;
        this.points.forEach(p => { if (p[s.key] == null) { pen = false; return; } d += `${pen ? 'L' : 'M'}${this.x(p).toFixed(2)} ${this.y(p[s.key]).toFixed(2)}`; pen = true; });
        return { ...s, d };
      });
    },
    tip() { return this.hover == null || !this.points.length ? null : this.points.reduce((a, b) => (Math.abs(this.x(b) - this.hover) < Math.abs(this.x(a) - this.hover) ? b : a)); },
  },
  methods: {
    fmtSpeed,
    x(p) { return 100 - (this.now - p.t) / SPAN * 100; },
    y(v) { return 100 - v / this.max * 100; },
    move(e) { const r = this.$refs.plot.getBoundingClientRect(); this.hover = Math.max(0, Math.min(100, (e.clientX - r.left) / r.width * 100)); },
  },
  template: `
  <div class="chart">
    <div class="chart-y"><span>{{ fmtSpeed(max) }}</span><span>{{ fmtSpeed(max / 2) }}</span><span>0</span></div>
    <div class="chart-plot" ref="plot" @pointermove="move" @pointerdown="move" @pointerleave="hover = null">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="Verlauf von Download und Upload in Mbit/s">
        <path d="M0 0H100M0 50H100" class="grid"/><path d="M0 100H100" class="base"/>
        <path v-for="l in lines" :key="l.key" :d="l.d" :class="l.key"/></svg>
      <template v-if="tip">
        <i class="cross" :style="{left: x(tip) + '%'}"></i>
        <template v-for="s in SERIES"><i v-if="tip[s.key] != null" class="pt" :class="s.key" :style="{left: x(tip) + '%', top: y(tip[s.key]) + '%'}"></i></template>
        <div class="chart-tip" :class="{flip: x(tip) > 60}" :style="{left: x(tip) + '%'}">
          <div v-for="s in SERIES"><i class="key" :class="s.key"></i><b>{{ fmtSpeed(tip[s.key]) }}</b> {{ s.label }}</div>
          <div class="tiny faint">vor {{ Math.round((now - tip.t) / 1000) }} s</div></div>
      </template>
    </div>
    <div class="chart-x"><span>60 s</span><span>30 s</span><span>jetzt</span></div>
  </div>`,
};

// ------------------------------------------------------------------ path
const PathView = {
  props: { info: Object, mac: String, choices: Array },
  emits: ['pick'],
  computed: {
    steps() {
      const c = this.info.client, link = l => ({ wireless: true, text: `${RADIO_BAND_LABEL[l.band] || 'Funk'} · ${l.rssi ?? '–'} dBm · ${fmtRate(l.tx_rate)}` });
      const out = [{ icon: 'phone', name: 'Dieses Gerät', sub: c.ssid, links: [] }];
      this.info.hops.forEach((h, i) => out.push({ icon: 'ap', name: h.name, sub: h.role === 'mesh' ? 'Mesh-Point' : 'Portal', links: i ? h.links.map(link) : [link(c)] }));
      const open = this.info.hops.at(-1).role === 'mesh';        // the way to the portal is not known (yet)
      out.push({ icon: 'server', name: 'HiveControl', links: [{ wireless: open, text: open ? 'Mesh' : 'LAN' }] });
      return out;
    },
  },
  template: `
  <div>
    <ol v-if="info?.client" class="path">
      <li v-for="(s, i) in steps" :key="i + s.name">
        <div v-if="s.links.length" class="p-link" :class="{wireless: s.links[0].wireless}"><span v-for="l in s.links">{{ l.text }}</span></div>
        <div class="p-hop"><span class="p-ico"><icon :name="s.icon" size="18"/></span><span class="bold ellipsis">{{ s.name }}</span><span class="spacer"></span><span class="small muted ellipsis">{{ s.sub }}</span></div>
      </li>
    </ol>
    <div v-else-if="info" class="small muted">Dieses Gerät ist kein WLAN-Client deiner APs oder wurde nicht erkannt.</div>
    <div v-else class="small muted">Weg wird ermittelt …</div>
    <select v-if="info && (info.manual || !info.client) && choices.length" class="input mt" :value="mac || ''" @change="$emit('pick', $event.target.value)" aria-label="Dieses Gerät auswählen">
      <option value="">Gerät auswählen</option><option v-for="c in choices" :value="c.mac">{{ c.ip || c.mac }} · {{ c.ap_name }}</option></select>
  </div>`,
};

// ------------------------------------------------------------------ view
const EMPTY = () => ({ down: null, up: null });

export const SpeedtestView = {
  components: { LiveChart, PathView },
  data() {
    return { mode: 'both', now: EMPTY(), points: [], sum: null, info: null, error: '', choices: [], mac: localStorage.getItem('hc.me') || '',
      SERIES, MODES: [{ value: 'both', label: 'Beides' }, { value: 'down', label: 'Download' }, { value: 'up', label: 'Upload' }] };
  },
  computed: { running() { return !!state.route.params.run; } },
  watch: {
    running: { immediate: true, handler(v) { v ? this.begin() : this.end(); } },
    mode(v) { if (this.runner) this.runner.mode = v; },
  },
  unmounted() { this.end(); },
  methods: {
    fmtSpeed, navigate,
    close() { location.replace('#/speedtest'); },       // no way back into a running test
    begin() {
      Object.assign(this, { now: EMPTY(), points: [], info: null, error: '', sum: { down: { n: 0, total: 0, max: 0 }, up: { n: 0, total: 0, max: 0 } } });
      this.runner = Vue.markRaw(new Runner(this.tick, e => { this.error = e; }));
      Object.assign(this.runner, { mode: this.mode, mac: this.mac });
      this.runner.start();
      // no traffic while the app is in the background
      this._vis = () => { if (document.hidden) this.runner.stop(); else { this.runner.start(); this.awake(); } };
      document.addEventListener('visibilitychange', this._vis);
      this.awake();
    },
    end() {
      if (!this.runner) return;
      this.runner.stop(); this.runner = null;
      document.removeEventListener('visibilitychange', this._vis);
      this._lock?.release().catch(() => {}); this._lock = null;
    },
    async awake() { try { this._lock = await navigator.wakeLock.request('screen'); } catch (e) { /* only available with HTTPS */ } },
    tick({ down, up, info }) {
      const t = performance.now();
      this.error = '';
      this.now = { down, up };
      this.points = [...this.points.filter(p => t - p.t <= SPAN), { t, down, up }];
      this.info = info;
      if (this.points.length > 4) for (const [k, v] of [['down', down], ['up', up]]) if (v != null) { const s = this.sum[k]; s.n++; s.total += v; s.max = Math.max(s.max, v); }
      if (info && (info.manual || !info.client) && !this.choices.length) this.loadChoices();
    },
    async loadChoices() { try { this.choices = (await get(`/api/clients?site_id=${state.siteId}`)).clients; } catch (e) { /* ignore */ } },
    pick(mac) { this.mac = mac; localStorage.setItem('hc.me', mac); if (this.runner) this.runner.mac = mac; },
    avg(k) { const s = this.sum?.[k]; return s && s.n ? s.total / s.n : null; },
  },
  template: `
  <div>
    <div v-if="!running" class="card speed-start">
      <template v-if="sum && (sum.down.n || sum.up.n)">
        <div class="speed-now"><div v-for="s in SERIES"><div class="small muted"><i class="key" :class="s.key"></i>{{ s.label }}</div>
          <div class="speed-num">{{ fmtSpeed(avg(s.key)) }}<small>Mbit/s</small></div><div class="tiny muted">Max. {{ fmtSpeed(sum[s.key].n ? sum[s.key].max : null) }}</div></div></div>
      </template>
      <template v-else><div class="hero-ico"><icon name="speed"/></div><p class="muted">Misst live dein WLAN bis zu HiveControl.</p></template>
      <button class="btn primary lg" @click="navigate('speedtest', {run: 1})">{{ sum ? 'Neu starten' : 'Starten' }}</button>
    </div>
    <teleport v-else to="body">
      <div class="speed" role="dialog" aria-label="Speedtest">
        <div class="speed-head"><h2>Speedtest</h2><span class="live"><span class="dot green"></span>Live</span><div class="spacer"></div>
          <button class="btn" @click="close">Beenden</button></div>
        <div class="speed-body">
          <div class="speed-main">
            <div class="speed-now"><div v-for="s in SERIES"><div class="small muted"><i class="key" :class="s.key"></i>{{ s.label }}</div>
              <div class="speed-num">{{ fmtSpeed(now[s.key]) }}<small>Mbit/s</small></div>
              <div class="tiny muted">Ø {{ fmtSpeed(avg(s.key)) }} · Max. {{ fmtSpeed(sum[s.key].n ? sum[s.key].max : null) }}</div></div></div>
            <div v-if="error" class="err-text">{{ error }}</div>
            <live-chart :points="points"/>
            <seg v-model="mode" block :options="MODES"/>
          </div>
          <div class="card card-pad speed-path"><path-view :info="info" :mac="mac" :choices="choices" @pick="pick"/></div>
        </div>
      </div>
    </teleport>
  </div>`,
};
