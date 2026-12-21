import { state, get, put, post, del, toast, toastError, watchJob, refreshDevices, refreshDiscovery, fmtUptime, fmtAgo, fmtRate, fmtDateTime, signalQuality, copyText, RADIO_BAND_LABEL } from '../core.js';

// ------------------------------------------------------------------ terminal
export const TerminalPane = {
  props: { deviceId: String, label: String },
  data() { return { full: false, status: 'connecting' }; },
  mounted() { this.connect(); },
  unmounted() { this.cleanup(); },
  methods: {
    connect() {
      this.cleanup();
      const term = new window.Terminal({
        cursorBlink: true, fontSize: 13, fontFamily: 'SF Mono, Menlo, Consolas, monospace', scrollback: 5000,
        theme: { background: '#0d0d10', foreground: '#e5e5ea', cursor: '#0a84ff', selectionBackground: '#0a84ff55' },
      });
      const fit = new window.FitAddon.FitAddon();
      term.loadAddon(fit);
      term.open(this.$refs.body);
      this.term = term; this.fit = fit;
      setTimeout(() => { try { fit.fit(); } catch (e) { /* ignore */ } }, 30);
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      const ws = new WebSocket(`${proto}://${location.host}/api/devices/${this.deviceId}/terminal`);
      ws.binaryType = 'arraybuffer';
      this.ws = ws;
      ws.onopen = () => { this.status = 'open'; ws.send(JSON.stringify({ t: 'r', c: term.cols, r: term.rows })); term.focus(); };
      ws.onmessage = ev => {
        if (typeof ev.data === 'string') {
          try {
            const m = JSON.parse(ev.data);
            const color = m.t === 'err' ? '31' : '90';
            term.write(`\r\n\x1b[${color}m${m.d}\x1b[0m\r\n`);
          } catch (e) { term.write(ev.data); }
        } else {
          term.write(new Uint8Array(ev.data));
        }
      };
      ws.onclose = () => { this.status = 'closed'; term.write('\r\n\x1b[90m[Verbindung getrennt – „Neu verbinden“ klicken]\x1b[0m\r\n'); };
      term.onData(d => { if (ws.readyState === 1) ws.send(JSON.stringify({ t: 'i', d })); });
      this.ro = new ResizeObserver(() => {
        try { fit.fit(); if (ws.readyState === 1) ws.send(JSON.stringify({ t: 'r', c: term.cols, r: term.rows })); } catch (e) { /* ignore */ }
      });
      this.ro.observe(this.$refs.body);
    },
    cleanup() {
      if (this.ro) this.ro.disconnect();
      if (this.ws) { this.ws.onclose = null; this.ws.close(); }
      if (this.term) this.term.dispose();
      this.ws = this.term = this.ro = null;
    },
    toggleFull() { this.full = !this.full; this.$nextTick(() => { try { this.fit.fit(); this.term.focus(); } catch (e) { /* ignore */ } }); },
    send(cmd) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify({ t: 'i', d: cmd + '\r' })); this.term && this.term.focus(); },
  },
  template: `
  <div>
    <div class="row mb wrap" style="gap:6px">
      <button class="btn sm" @click="send('show interface')">show interface</button>
      <button class="btn sm" @click="send('show station')">show station</button>
      <button class="btn sm" @click="send('show amrp neighbor')">show amrp neighbor</button>
      <button class="btn sm" @click="send('show acsp')">show acsp</button>
      <button class="btn sm" @click="send('show running-config')">show running-config</button>
    </div>
    <div class="term-wrap" :class="{full}">
      <div class="term-bar"><div class="lights"><i style="background:#ff5f57"></i><i style="background:#febc2e"></i><i style="background:#28c840"></i></div>
        <span class="term-host">{{ label }}</span><div class="spacer"></div>
        <button class="btn ghost sm" style="color:#a1a1a6" @click="connect">Neu verbinden</button>
        <button class="btn ghost sm icon" style="color:#a1a1a6" @click="toggleFull" title="Vollbild"><icon name="expand"/></button></div>
      <div class="term-body" ref="body"></div>
    </div>
    <div class="tiny faint mt-s">Direkter Zugriff auf die HiveOS-CLI. Manuelle Änderungen an verwalteten Einstellungen werden bei der nächsten Provisionierung überschrieben – dauerhafte Zusatzbefehle unter „Einstellungen → Zusätzliche CLI-Befehle“ eintragen. Mit <span class="kbd">save config</span> speichern.</div>
  </div>`,
};

// ------------------------------------------------------------------ drawer
const BLANK_RADIO = () => ({ enabled: null, channel: null, power: null, width: null });

export const DeviceDrawer = {
  components: { TerminalPane },
  props: { id: String },
  data() {
    return {
      tab: 'overview', d: null, site: null, timer: null,
      form: null, saving: false,
      cfg: null, cfgLoading: false, cfgErr: '',
      creds: null, confirm: null, moveTo: '', assign: null, busy: null,
    };
  },
  computed: {
    st() { return this.d?.status || {}; },
    radios() { return this.st.radios || {}; },
    clients() { return this.st.clients || []; },
    online() { return this.d?.state === 'online'; },
    hasHw() { return !!this.d?.mac; },
    channels() { return this.d?.channels || {}; },
    otherDevices() { return state.devices.filter(x => x.id !== this.id && x.mac); },
    tabs() {
      const t = [{ value: 'overview', label: 'Übersicht' }, { value: 'radio', label: 'Funk & WLANs' }, { value: 'ports', label: 'Ports' }, { value: 'settings', label: 'Einstellungen' }];
      if (this.hasHw) t.push({ value: 'terminal', label: 'Terminal' }, { value: 'config', label: 'Konfiguration' });
      return t;
    },
    uplink() {
      const m = this.st.mesh || {};
      if (m.is_portal) return { type: 'lan', text: 'LAN (Portal)', detail: this.st.ports?.eth0?.speed || '' };
      if (m.uplink_wireless) {
        const all = m.hive_neighbors || [];
        const nb = all.find(n => n.mac === m.portal_mac) || all[0];
        // the other band's link to the same AP (radio MACs differ only in the last byte)
        const nbs = nb ? [nb, ...all.filter(n => n !== nb && n.band !== nb.band && n.mac.slice(0, 14) === nb.mac.slice(0, 14))] : [];
        return { type: 'mesh', text: 'WLAN-Mesh', nb, nbs };
      }
      return { type: 'unknown', text: 'Unbekannt' };
    },
    ledDefault() { return { on: 'Ein', eco: 'Eco', off: 'Aus' }[this.site?.defaults?.led?.mode || 'on']; },
    eth1Default() { const e = this.site?.defaults?.eth1 || {}; return this.portText(e); },
    hist() { return (this.d?.history || []).map(h => h.clients); },
  },
  watch: { id() { this.reset(); this.load(); } },
  mounted() { this.reset(); this.load(); this.timer = setInterval(() => this.load(true), 4000); this._k = e => { if (e.key === 'Escape' && !document.querySelector('.modal')) this.close(); }; document.addEventListener('keydown', this._k); },
  unmounted() { clearInterval(this.timer); document.removeEventListener('keydown', this._k); },
  methods: {
    fmtUptime, fmtAgo, fmtRate, fmtDateTime, signalQuality, bandLabel: b => RADIO_BAND_LABEL[b] || '',
    reset() { this.tab = state.drawerTab || 'overview'; state.drawerTab = null; this.d = null; this.form = null; this.cfg = null; this.creds = null; this.confirm = null; this.assign = null; },
    close() { state.drawerDevice = null; },
    async load(bg = false) {
      try {
        const d = await get(`/api/devices/${this.id}`);
        this.d = d;
        if (!this.site || this.site.id !== d.site_id || !bg) this.site = await get(`/api/sites/${d.site_id}`);
        if (!this.form) this.initForm();
      } catch (e) { if (e.status === 404) this.close(); }
    },
    initForm() {
      const o = JSON.parse(JSON.stringify(this.d.overrides));
      this.form = {
        name: this.d.name,
        band24: { ...BLANK_RADIO(), ...o.band24 }, band5: { ...BLANK_RADIO(), ...o.band5 },
        led: o.led ? o.led.mode : null,
        eth1: o.eth1 ? { ...o.eth1 } : null,
        wifi0_mode: o.wifi0_mode || null,
        wifi1_mode: o.wifi1_mode || null,
        networks: o.networks ? [...o.networks] : null,
        device_password: o.device_password || '',
        extra_cli: (o.extra_cli || []).join('\n'),
      };
    },
    portText(e) {
      if (!e || !e.mode) return '–';
      return { uplink: 'Uplink (Backhaul)', access: `Access · VLAN ${e.vlan || 'nativ'}`, trunk: `Trunk · ${e.allowed_vlans || 'all'}${e.vlan ? ' · nativ ' + e.vlan : ''}`, disabled: 'Deaktiviert' }[e.mode];
    },
    async save(part) {
      this.saving = true;
      const f = this.form;
      const ov = {};
      if (part === 'radio') {
        const clean = b => ({ enabled: b.enabled, channel: b.channel, power: b.power, width: b.width });
        ov.band24 = clean(f.band24); ov.band5 = clean(f.band5); ov.wifi0_mode = f.wifi0_mode; ov.wifi1_mode = f.wifi1_mode; ov.networks = f.networks;
      } else if (part === 'ports') {
        ov.eth1 = f.eth1;
      } else if (part === 'settings') {
        ov.led = f.led ? { mode: f.led } : null;
        ov.device_password = f.device_password || null;
        ov.extra_cli = f.extra_cli.split('\n').map(x => x.trim()).filter(Boolean);
      }
      try {
        const body = { overrides: ov };
        if (part === 'settings') body.name = f.name;
        await put(`/api/devices/${this.id}`, body);
        toast('ok', 'Gespeichert', this.hasHw ? 'Die Konfiguration wird jetzt auf den Access Point übertragen.' : 'Wird angewendet, sobald Hardware zugeordnet ist.');
        this.form = null; await this.load(); refreshDevices();
      } catch (e) { toastError(e, 'Speichern fehlgeschlagen'); } finally { this.saving = false; }
    },
    async action(kind) {
      this.busy = kind;
      try {
        if (kind === 'provision') { watchJob(await post(`/api/devices/${this.id}/provision`)); }
        if (kind === 'reconnect') { await post(`/api/devices/${this.id}/reconnect`); toast('ok', 'Verbindung wird neu aufgebaut'); }
        if (kind === 'reboot') { await post(`/api/devices/${this.id}/reboot`); toast('ok', 'Neustart ausgelöst', 'Der Access Point ist in ca. 2–3 Minuten wieder erreichbar.'); }
        if (kind === 'forget' || kind === 'reset') {
          await del(`/api/devices/${this.id}?reset=${kind === 'reset'}`);
          toast('ok', kind === 'reset' ? 'Wird zurückgesetzt' : 'Gerät entfernt', kind === 'reset' ? 'Der AP startet mit Werkseinstellungen neu und erscheint danach wieder unter „Neu gefunden“.' : '');
          this.close(); refreshDevices(); return;
        }
        if (kind === 'move') {
          await post(`/api/devices/${this.id}/move`, { site_id: this.moveTo });
          toast('ok', 'Verschoben'); this.close(); refreshDevices(); return;
        }
      } catch (e) { toastError(e); } finally { this.confirm = null; this.busy = null; }
    },
    async loadConfig() {
      this.cfgLoading = true; this.cfgErr = '';
      try { this.cfg = await get(`/api/devices/${this.id}/config`); } catch (e) { this.cfgErr = e.message; } finally { this.cfgLoading = false; }
    },
    async showCreds() {
      try { this.creds = await get(`/api/devices/${this.id}/credentials`); } catch (e) { toastError(e); }
    },
    async kick(c) {
      try { await post(`/api/devices/${this.id}/kick`, { mac: c.mac }); toast('ok', 'Client getrennt', c.mac); } catch (e) { toastError(e); }
    },
    startAssign() { this.assign = { source: '', ip: '', busy: false, err: '' }; refreshDiscovery(); },
    async doAssign() {
      const a = this.assign; a.busy = true; a.err = '';
      try {
        const body = a.source.startsWith('ip:') ? { ip: a.source.slice(3) } : { source_device_id: a.source };
        const r = await post(`/api/devices/${this.id}/assign`, body);
        watchJob(r.job); this.assign = null; await refreshDevices(); state.drawerDevice = r.device.id; this.load();
      } catch (e) { a.err = e.message; } finally { a.busy = false; }
    },
    toggleNet(id) {
      const f = this.form;
      const all = (this.site?.wifi || []).map(w => w.id);
      let cur = f.networks ? [...f.networks] : [...all];
      cur = cur.includes(id) ? cur.filter(x => x !== id) : [...cur, id];
      f.networks = cur;
    },
    netOn(id) { return this.form.networks === null || this.form.networks.includes(id); },
    chanOptions(r) { return (this.channels[r] || []).map(c => c.channel); },
    sysChan(b) { const r = this.site?.radio?.[b]; return r ? (r.channel === 'auto' ? 'Auto' : 'Kanal ' + r.channel) : ''; },
    sysPower(b) { const r = this.site?.radio?.[b]; return r ? (r.power === 'auto' ? 'Auto' : r.power + ' dBm') : ''; },
    sysWidth() { return (this.site?.radio?.band5?.width || 40) + ' MHz'; },
    sysMode24() { const h = this.site?.hive || {}; return h.mesh_24ghz && h.backhaul !== 'lan' ? 'Clients + Mesh' : 'Nur Clients'; },
    sysMode() { return { lan: 'Nur Clients', auto: 'Clients + Mesh', mesh: 'Nur Mesh' }[this.site?.hive?.backhaul || 'auto']; },
    setEth1Custom(on) { this.form.eth1 = on ? { mode: 'access', vlan: null, allowed_vlans: 'all', ...(this.site?.defaults?.eth1 || {}) } : null; },
    fmtSpeed(v) {
      const m = /^(\d+)\s*Mbps/i.exec(v || ''); if (!m) return v || '–';
      const n = Number(m[1]); return n >= 1000 ? `${n / 1000} Gbit/s` : `${n} Mbit/s`;
    },
    portMode(p) {
      if (!p) return '–';
      if (p.shutdown || p.admin_up === false) return 'Deaktiviert';
      const m = (p.mode || '').toLowerCase();
      return { backhaul: 'Uplink', 'bridge-access': 'Access', 'bridge-802.1q': 'Trunk', access: 'Access' }[m] || p.mode || '–';
    },
    lineCls(s) { return { unbind: 'del', reset: 'chg', delete: 'del', set: 'add' }[s.phase]; },
    linePrefix(s) { return { unbind: '−', reset: '~', delete: '−', set: '+' }[s.phase]; },
  },
  template: `
  <teleport to="body">
  <div class="overlay" @click="close"></div>
  <div class="drawer" v-if="d">
    <div class="drawer-head">
      <div class="ap-ico" :class="{online: online && d.led !== 'off', ledoff: online && d.led === 'off', offline: hasHw && !online, warn: !hasHw}" style="width:44px;height:44px;flex-basis:44px;border-radius:12px"></div>
      <div style="flex:1;min-width:0"><h2 class="ellipsis">{{ d.name }}</h2>
        <div class="row small muted" style="gap:8px"><state-badge :state="d.state" :busy="d.busy"/><span>·</span><span>{{ d.model || 'AP230' }}</span><span v-if="d.ip">· <span class="mono">{{ d.ip }}</span></span></div></div>
      <button class="btn ghost icon" @click="close"><icon name="close"/></button>
    </div>
    <div class="drawer-tabs"><seg v-model="tab" :options="tabs"/></div>
    <div class="drawer-body">

      <!-- ================= OVERVIEW ================= -->
      <template v-if="tab === 'overview'">
        <div v-if="!hasHw" class="card card-pad mb">
          <div class="bold">Keine Hardware zugeordnet</div>
          <div class="small muted mt-s">Dieser Geräteplatz enthält nur Konfiguration. Ordne einen Access Point zu – neu gefunden oder bereits verwaltet (z. B. beim Austausch eines defekten Geräts).</div>
          <button class="btn primary mt" @click="startAssign"><icon name="link"/>Hardware zuordnen</button>
        </div>
        <template v-else>
          <div v-if="d.error && !online" class="banner warn mb"><div class="b-ico"><icon name="alert"/></div><div class="small">{{ d.error }}</div></div>
          <div v-if="d.last_apply && d.last_apply.ok === false" class="banner warn mb"><div class="b-ico"><icon name="alert"/></div>
            <div style="flex:1"><div class="bold small">Letzte Konfiguration nicht vollständig</div><div class="tiny">{{ d.last_apply.message }}</div></div>
            <button class="btn sm" @click="tab='config'; loadConfig()">Details</button></div>
          <div class="grid grid-4">
            <div class="card stat" style="padding:14px"><div class="s-label">Clients</div><div class="s-value" style="font-size:24px">{{ d.clients }}</div></div>
            <div class="card stat" style="padding:14px"><div class="s-label">CPU</div><div class="s-value" style="font-size:24px">{{ d.cpu != null ? Math.round(d.cpu) : '–' }}<small>%</small></div></div>
            <div class="card stat" style="padding:14px"><div class="s-label">Speicher</div><div class="s-value" style="font-size:24px">{{ d.memory != null ? Math.round(d.memory) : '–' }}<small>%</small></div></div>
            <div class="card stat" style="padding:14px"><div class="s-label">Temperatur</div><div class="s-value" style="font-size:24px">{{ d.temperature ?? '–' }}<small>°C</small></div></div>
          </div>

          <div class="section-title mt-l">Funkmodule</div>
          <div class="grid grid-2">
            <div class="card card-pad" v-for="(r, key) in {wifi0: '2,4 GHz', wifi1: '5 GHz'}" :key="key">
              <div class="row"><icon name="radio" size="18" style="color:var(--accent)"/><span class="bold">{{ r }}</span><div class="spacer"></div>
                <span class="badge" :class="radios[key]?.channel ? 'green' : ''">{{ radios[key]?.channel ? 'Kanal ' + radios[key].channel : 'inaktiv' }}</span></div>
              <div class="kv mt" style="grid-template-columns:110px 1fr">
                <span class="k">Kanalbreite</span><span class="v">{{ radios[key]?.width ? radios[key].width + ' MHz' : '–' }}</span>
                <span class="k">Sendeleistung</span><span class="v">{{ radios[key]?.tx_power != null ? radios[key].tx_power + ' dBm' : '–' }}{{ radios[key]?.eirp ? ' (EIRP ' + radios[key].eirp + ')' : '' }}</span>
                <span class="k">Rauschen</span><span class="v">{{ radios[key]?.noise_floor != null ? radios[key].noise_floor + ' dBm' : '–' }}</span>
                <span class="k">Modus</span><span class="v">{{ {access:'Clients', dual:'Clients + Mesh', backhaul:'Nur Mesh'}[radios[key]?.mode] || '–' }}</span>
                <span class="k">Clients</span><span class="v">{{ radios[key]?.clients ?? 0 }}</span>
              </div>
              <div class="mt-s"><div class="row tiny muted"><span>Kanalauslastung</span><div class="spacer"></div><span>{{ radios[key]?.util_total ?? 0 }} %</span></div>
                <bar :value="radios[key]?.util_total || 0" auto class="mt-s"/></div>
              <div class="chip-list mt-s"><span v-for="s in radios[key]?.ssids || []" class="badge blue">{{ s }}</span></div>
            </div>
          </div>

          <div class="section-title mt-l">Uplink</div>
          <div class="card card-pad">
            <div class="row"><div class="c-ico" style="width:36px;height:36px;border-radius:10px;display:grid;place-items:center" :style="{background: uplink.type==='mesh' ? 'var(--accent-soft)' : 'var(--bg-sunken)', color: uplink.type==='mesh' ? 'var(--accent)' : 'var(--text-2)'}">
                <icon :name="uplink.type === 'mesh' ? 'mesh' : 'cable'" size="19"/></div>
              <div style="flex:1"><div class="bold">{{ uplink.text }}</div>
                <div class="small muted" v-if="uplink.type === 'lan'">ETH0 · {{ fmtSpeed(uplink.detail) }} · Hive {{ st.mesh?.hive }}</div>
                <div class="small muted" v-for="nb in uplink.nbs || []">über {{ nb.mac }} · {{ bandLabel(nb.band) }} Kanal {{ nb.channel }} · {{ fmtRate(nb.tx_rate) }}</div></div>
              <div v-if="uplink.nb"><signal v-for="nb in uplink.nbs" :rssi="nb.rssi" show-label/></div></div>
          </div>

          <div class="section-title mt-l">Verbundene Clients ({{ clients.length }})</div>
          <div class="card">
            <table class="tbl" v-if="clients.length"><thead><tr><th>Client</th><th>WLAN</th><th>Signal</th><th class="num">Rate</th><th></th></tr></thead>
              <tbody><tr v-for="c in clients" :key="c.mac">
                <td><div class="mono small">{{ c.mac }}</div><div class="tiny muted">{{ c.ip || '–' }}</div></td>
                <td class="small">{{ c.ssid }}<div class="tiny faint">{{ c.band }} GHz · Kanal {{ c.channel }}</div></td>
                <td><signal :rssi="c.rssi" show-label/><div class="tiny faint">SNR {{ c.snr ?? '–' }} dB</div></td>
                <td class="num small">{{ fmtRate(c.tx_rate) }}</td>
                <td class="right"><button class="btn ghost sm" @click="kick(c)">Trennen</button></td></tr></tbody></table>
            <div v-else class="muted small center" style="padding:22px">Keine Clients verbunden.</div>
          </div>

          <div class="section-title mt-l">Gerät</div>
          <div class="card card-pad"><div class="kv">
            <span class="k">MAC-Adresse</span><span class="v mono">{{ d.mac }}</span>
            <span class="k">Seriennummer</span><span class="v mono">{{ d.serial }}</span>
            <span class="k">Firmware</span><span class="v">HiveOS {{ d.firmware }}</span>
            <span class="k">Hostname</span><span class="v mono">{{ d.hostname }}</span>
            <span class="k">Laufzeit</span><span class="v">{{ fmtUptime(d.uptime) }}</span>
            <span class="k">IP / Gateway</span><span class="v mono">{{ st.mgt0?.ip || d.ip }} / {{ st.mgt0?.gateway || '–' }} {{ st.mgt0?.dhcp ? '(DHCP)' : '' }}</span>
            <span class="k">Übernommen</span><span class="v">{{ fmtDateTime(d.adopted_at) }}</span>
            <span class="k">Konfiguriert</span><span class="v">{{ d.last_apply?.at ? fmtAgo(d.last_apply.at) + ' – ' + d.last_apply.message : '–' }}</span>
          </div>
          <div class="row mt wrap">
            <button class="btn" @click="action('provision')"><icon name="refresh"/>Neu provisionieren</button>
            <button class="btn" @click="action('reconnect')"><icon name="link"/>Neu verbinden</button>
            <button class="btn danger" @click="confirm = 'reboot'"><icon name="power"/>Neustart</button>
          </div></div>
        </template>
      </template>

      <!-- ================= RADIO ================= -->
      <template v-if="tab === 'radio' && form">
        <div class="small muted mb">Leere Auswahl „Wie System“ übernimmt die Einstellungen aus <b>WLANs → Funk</b> bzw. <b>Mesh</b>. Abweichungen gelten nur für diesen Access Point.</div>
        <div class="card mb" v-for="b in [{k:'band24', r:'wifi0', t:'2,4 GHz'}, {k:'band5', r:'wifi1', t:'5 GHz'}]" :key="b.k">
          <div class="card-head"><icon name="radio" size="18" style="color:var(--accent)"/><h3>{{ b.t }}</h3></div>
          <div class="form-grid" style="padding:14px 20px 18px">
            <div class="field"><label>Funkmodul</label>
              <select class="input" v-model="form[b.k].enabled"><option :value="null">Wie System (aktiv)</option><option :value="true">Aktiv</option><option :value="false">Keine WLANs ausstrahlen</option></select></div>
            <div class="field"><label>Kanal</label>
              <select class="input" v-model="form[b.k].channel"><option :value="null">Wie System ({{ sysChan(b.k) }})</option><option value="auto">Automatisch</option>
                <option v-for="c in chanOptions(b.r)" :value="c">Kanal {{ c }}</option></select></div>
            <div class="field"><label>Sendeleistung</label>
              <select class="input" v-model="form[b.k].power"><option :value="null">Wie System ({{ sysPower(b.k) }})</option><option value="auto">Automatisch</option>
                <option v-for="p in 20" :value="p">{{ p }} dBm</option></select></div>
            <div class="field" v-if="b.k === 'band5'"><label>Kanalbreite</label>
              <select class="input" v-model="form.band5.width"><option :value="null">Wie System ({{ sysWidth() }})</option><option :value="20">20 MHz</option><option :value="40">40 MHz</option><option :value="80">80 MHz</option></select></div>
            <div class="field" v-if="b.k === 'band24'"><label>2,4-GHz-Modus</label>
              <select class="input" v-model="form.wifi0_mode"><option :value="null">Wie System ({{ sysMode24() }})</option><option value="dual">Clients + Mesh-Backhaul</option><option value="access">Nur Clients</option></select></div>
            <div class="field" v-if="b.k === 'band5'"><label>5-GHz-Modus</label>
              <select class="input" v-model="form.wifi1_mode"><option :value="null">Wie System ({{ sysMode() }})</option><option value="dual">Clients + Mesh-Backhaul</option><option value="access">Nur Clients</option><option value="backhaul">Nur Mesh-Backhaul</option></select></div>
          </div>
        </div>
        <div class="card mb">
          <div class="card-head"><icon name="wifi" size="18" style="color:var(--accent)"/><h3>WLANs auf diesem Access Point</h3><div class="spacer"></div>
            <seg :model-value="form.networks === null" @update:model-value="v => form.networks = v ? null : (site.wifi || []).map(w => w.id)" :options="[{value:true,label:'Alle'},{value:false,label:'Auswahl'}]"/></div>
          <div style="padding:8px 20px 14px">
            <label v-for="w in site?.wifi || []" :key="w.id" class="checkbox" :style="{opacity: form.networks === null ? .6 : 1}">
              <input type="checkbox" :checked="netOn(w.id)" :disabled="form.networks === null" @change="toggleNet(w.id)">
              <span class="bold">{{ w.ssid }}</span><span class="tiny muted">{{ {both:'2,4 + 5 GHz','2.4':'2,4 GHz','5':'5 GHz'}[w.bands] }}{{ w.enabled ? '' : ' · deaktiviert' }}</span></label>
            <div v-if="!(site?.wifi || []).length" class="small muted">Noch keine WLANs angelegt.</div>
          </div>
        </div>
        <div class="row"><div class="spacer"></div><button class="btn" @click="form = null; initForm()">Verwerfen</button>
          <button class="btn primary" :disabled="saving" @click="save('radio')"><span v-if="saving" class="spinner sm white"></span>Speichern & anwenden</button></div>
      </template>

      <!-- ================= PORTS ================= -->
      <template v-if="tab === 'ports' && form">
        <div class="card card-pad mb">
          <div class="row" style="gap:18px;justify-content:center">
            <div class="col" style="align-items:center;gap:6px"><div class="port" :class="{up: st.ports?.eth0?.oper_up}"><div class="jack"></div><div class="pl">ETH0</div></div>
              <div class="tiny muted">{{ st.ports?.eth0?.oper_up ? fmtSpeed(st.ports.eth0.speed) : 'kein Link' }}</div><span class="badge">PoE · Uplink</span></div>
            <div class="col" style="align-items:center;gap:6px"><div class="port" :class="{up: st.ports?.eth1?.oper_up}"><div class="jack"></div><div class="pl">ETH1</div></div>
              <div class="tiny muted">{{ st.ports?.eth1?.oper_up ? fmtSpeed(st.ports.eth1.speed) : 'kein Link' }}</div><span class="badge">{{ portMode(st.ports?.eth1) }}</span></div>
          </div>
        </div>
        <div class="card mb">
          <div class="card-head"><h3>ETH0 – Uplink</h3></div>
          <div class="small muted" style="padding:6px 20px 16px">Der PoE-Port verbindet den Access Point mit dem Netzwerk (Backhaul) und bleibt aus Sicherheitsgründen immer im Uplink-Modus. Die Management-IP wird per DHCP bezogen.</div>
        </div>
        <div class="card mb">
          <div class="card-head"><h3>ETH1</h3><div class="spacer"></div>
            <seg :model-value="form.eth1 !== null" @update:model-value="setEth1Custom" :options="[{value:false,label:'Wie System'},{value:true,label:'Eigene'}]"/></div>
          <div style="padding:12px 20px 18px">
            <div v-if="form.eth1 === null" class="small muted">System-Standard: <b>{{ eth1Default }}</b> (änderbar unter Systeme → Einstellungen)</div>
            <template v-else>
              <seg v-model="form.eth1.mode" block :options="[{value:'access',label:'Access'},{value:'uplink',label:'Uplink'},{value:'trunk',label:'Trunk'},{value:'disabled',label:'Aus'}]"/>
              <div class="small muted mt-s">{{ {uplink:'Zweiter Backhaul-Port, z. B. zum Durchschleifen zu weiteren APs.', access:'Ein Endgerät (Drucker, PC, Kamera …) in genau einem VLAN.', trunk:'VLAN-fähiger Switch oder weiterer AP mit mehreren getaggten VLANs.', disabled:'Port ist abgeschaltet.'}[form.eth1.mode] }}</div>
              <div class="form-grid mt" v-if="form.eth1.mode === 'access' || form.eth1.mode === 'trunk'">
                <div class="field"><label>{{ form.eth1.mode === 'access' ? 'VLAN' : 'Natives VLAN' }}</label><input class="input" type="number" min="1" max="4094" v-model.number="form.eth1.vlan" placeholder="leer = Management-VLAN"></div>
                <div class="field" v-if="form.eth1.mode === 'trunk'"><label>Erlaubte VLANs</label><input class="input mono" v-model="form.eth1.allowed_vlans" placeholder="all oder 10,20-30"></div>
              </div>
            </template>
          </div>
        </div>
        <div class="row"><div class="spacer"></div><button class="btn" @click="form = null; initForm()">Verwerfen</button>
          <button class="btn primary" :disabled="saving" @click="save('ports')"><span v-if="saving" class="spinner sm white"></span>Speichern & anwenden</button></div>
      </template>

      <!-- ================= SETTINGS ================= -->
      <template v-if="tab === 'settings' && form">
        <div class="card mb">
          <div class="setting"><div class="s-text"><div class="s-title">Name</div><div class="s-desc">Wird auch als Hostname gesetzt ({{ d.hostname }})</div></div>
            <div class="s-ctrl"><input class="input" v-model="form.name"></div></div>
          <div class="setting"><div class="s-text"><div class="s-title">Status-LEDs</div><div class="s-desc">Eco: LEDs gehen nach 24 h in einen sparsamen Blinkmodus. System: {{ ledDefault }}</div></div>
            <div class="s-ctrl"><seg v-model="form.led" :options="[{value:null,label:'System'},{value:'on',label:'Ein'},{value:'eco',label:'Eco'},{value:'off',label:'Aus'}]"/></div></div>
        </div>
        <div class="card mb">
          <div class="card-head"><icon name="key" size="18" style="color:var(--accent)"/><h3>SSH- / Admin-Zugang</h3></div>
          <div class="setting"><div class="s-text"><div class="s-title">Aktuelle Zugangsdaten</div><div class="s-desc">Benutzer <b>{{ d.username }}</b> · {{ d.password_synced ? 'entspricht dem Soll-Passwort' : 'Passwortänderung ausstehend' }} · Hostkey <span class="mono">{{ (d.host_key || '').slice(0, 26) }}…</span></div></div>
            <div class="s-ctrl"><button class="btn sm" @click="showCreds">Anzeigen</button></div></div>
          <div v-if="creds" class="setting"><div class="s-text"><password-input :model-value="creds.password" readonly/><div class="tiny muted mt-s">ssh {{ creds.username }}@{{ d.ip }}</div></div></div>
          <div class="setting"><div class="s-text"><div class="s-title">Eigenes Passwort für diesen AP</div><div class="s-desc">Leer lassen = System-Passwort (Systeme → Einstellungen). Wird beim Anwenden per SSH geändert und anschließend verifiziert.</div></div></div>
          <div style="padding:0 20px 16px"><password-input v-model="form.device_password" generate placeholder="System-Passwort verwenden"/></div>
        </div>
        <div class="card mb">
          <div class="card-head"><icon name="terminal" size="18" style="color:var(--accent)"/><h3>Zusätzliche CLI-Befehle</h3></div>
          <div style="padding:8px 20px 16px"><div class="small muted mb">Werden nach der generierten Konfiguration angewendet – für alle HiveOS-Funktionen, die die Oberfläche nicht abbildet. Ein Befehl pro Zeile.</div>
            <textarea class="input" v-model="form.extra_cli" placeholder="z. B. ntp server 192.168.1.1"></textarea></div>
        </div>
        <div class="row mb"><div class="spacer"></div><button class="btn" @click="form = null; initForm()">Verwerfen</button>
          <button class="btn primary" :disabled="saving" @click="save('settings')"><span v-if="saving" class="spinner sm white"></span>Speichern & anwenden</button></div>

        <div class="card">
          <div class="card-head"><h3>Verwaltung</h3></div>
          <div class="setting"><div class="s-text"><div class="s-title">In anderes System verschieben</div></div>
            <div class="s-ctrl"><select class="input" v-model="moveTo" style="width:170px"><option value="" disabled>System wählen</option><option v-for="s in state.sites.filter(s => s.id !== d.site_id)" :value="s.id">{{ s.name }}</option></select>
              <button class="btn sm" :disabled="!moveTo" @click="action('move')">Verschieben</button></div></div>
          <div class="setting"><div class="s-text"><div class="s-title">Hardware tauschen</div><div class="s-desc">Konfiguration dieses Geräts auf einen anderen Access Point übertragen.</div></div>
            <div class="s-ctrl"><button class="btn sm" @click="startAssign"><icon name="swap"/>Zuordnen</button></div></div>
          <div class="setting"><div class="s-text"><div class="s-title">Aus Controller entfernen</div><div class="s-desc">Der AP behält seine aktuelle Konfiguration.</div></div>
            <div class="s-ctrl"><button class="btn sm danger" @click="confirm = 'forget'">Entfernen</button></div></div>
          <div class="setting" v-if="hasHw"><div class="s-text"><div class="s-title">Zurücksetzen & entfernen</div><div class="s-desc">Werkseinstellungen wiederherstellen (Passwort wieder „aerohive“).</div></div>
            <div class="s-ctrl"><button class="btn sm danger solid" @click="confirm = 'reset'">Zurücksetzen</button></div></div>
        </div>
      </template>

      <!-- ================= TERMINAL ================= -->
      <template v-if="tab === 'terminal'">
        <terminal-pane :device-id="id" :label="(d.username || 'admin') + '@' + d.ip + ' – ' + d.name"/>
      </template>

      <!-- ================= CONFIG ================= -->
      <template v-if="tab === 'config'">
        <div class="row mb"><div class="bold">Soll-/Ist-Vergleich</div><div class="spacer"></div>
          <button class="btn sm" @click="loadConfig" :disabled="cfgLoading"><span v-if="cfgLoading" class="spinner sm"></span><icon v-else name="refresh"/>Aktualisieren</button>
          <button class="btn sm primary" @click="action('provision')">Jetzt anwenden</button></div>
        <div v-if="cfgErr" class="err-text mb">{{ cfgErr }}</div>
        <div v-if="!cfg && !cfgLoading && !cfgErr" class="center"><button class="btn" @click="loadConfig">Konfiguration vom AP laden</button></div>
        <template v-if="cfg">
          <div class="banner mb" :class="{warn: !cfg.in_sync}"><div class="b-ico"><icon :name="cfg.in_sync ? 'check' : 'alert'"/></div>
            <div class="small">{{ cfg.in_sync ? 'Der Access Point entspricht exakt der gewünschten Konfiguration.' : cfg.steps.length + ' Befehl(e) ausstehend – werden beim nächsten Anwenden ausgeführt.' }}{{ cfg.password_change ? ' Zusätzlich: Passwortwechsel.' : '' }}</div></div>
          <template v-if="cfg.steps.length"><div class="section-title">Ausstehende Befehle</div>
            <div class="code"><div v-for="s in cfg.steps" :class="lineCls(s)">{{ linePrefix(s) }} {{ s.command }}</div></div></template>
          <div class="section-title mt">Generierte Konfiguration</div>
          <div class="code"><div v-for="l in cfg.desired">{{ l }}</div></div>
          <div class="section-title mt">Running-Config des Access Points</div>
          <div class="code"><div v-for="l in cfg.running">{{ l }}</div></div>
          <template v-if="cfg.unmanaged.length"><div class="section-title mt">Nicht verwaltete Zeilen (bleiben unverändert)</div>
            <div class="code"><div v-for="l in cfg.unmanaged" class="faint">{{ l }}</div></div></template>
        </template>
        <template v-if="d.last_apply?.errors?.length"><div class="section-title mt">Fehler beim letzten Anwenden</div>
          <div class="code"><div v-for="e in d.last_apply.errors"><span class="del">{{ e.command }}</span>\n  → {{ e.output }}</div></div></template>
      </template>
    </div>
  </div>

  <modal v-if="confirm" :title="{reboot:'Access Point neu starten?', forget:'Gerät entfernen?', reset:'Auf Werkseinstellungen zurücksetzen?'}[confirm]" @close="confirm = null">
    <div v-if="busy" class="small muted mb">Warte, bis der Access Point den Neustart bestätigt …</div>
    <div class="small">{{ {reboot:'Clients werden während des Neustarts (ca. 2–3 Minuten) getrennt.', forget:'Der Access Point wird nicht mehr verwaltet, behält aber seine Konfiguration und das gesetzte Passwort.', reset:'Die gesamte Konfiguration des Access Points wird gelöscht. Er startet neu und kann danach erneut übernommen werden.'}[confirm] }}</div>
    <template #foot><button class="btn" @click="confirm = null">Abbrechen</button>
      <button class="btn danger solid" :disabled="!!busy" @click="action(confirm)"><span v-if="busy" class="spinner sm white"></span>{{ {reboot:'Neu starten', forget:'Entfernen', reset:'Zurücksetzen'}[confirm] }}</button></template>
  </modal>

  <modal v-if="assign" title="Hardware zuordnen" @close="assign = null">
    <div class="small muted mb">Die Konfiguration von „{{ d.name }}“ wird auf das gewählte Gerät übertragen.</div>
    <div class="field"><label>Gerät</label>
      <select class="input" v-model="assign.source"><option value="" disabled>Bitte wählen</option>
        <optgroup label="Neu gefunden" v-if="state.discovered.length"><option v-for="f in state.discovered" :value="'ip:' + f.ip">{{ f.model }} · {{ f.ip }} · {{ f.mac }}</option></optgroup>
        <optgroup label="Bereits verwaltet" v-if="otherDevices.length"><option v-for="x in otherDevices" :value="x.id">{{ x.name }} · {{ x.ip }} · {{ x.mac }}</option></optgroup>
      </select></div>
    <div class="tiny muted mt-s">Bei einem bereits verwalteten Gerät wird dessen bisheriger Eintrag ersetzt.</div>
    <div v-if="assign.err" class="err-text mt-s">{{ assign.err }}</div>
    <template #foot><button class="btn" @click="assign = null">Abbrechen</button>
      <button class="btn primary" :disabled="!assign.source || assign.busy" @click="doAssign"><span v-if="assign.busy" class="spinner sm white"></span>Zuordnen</button></template>
  </modal>
  </teleport>`,
};
