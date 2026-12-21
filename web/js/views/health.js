import { state, get, post, put, toast, toastError, fmtAgo, fmtTime, fmtDateTime, setTheme, navigate } from '../core.js';

export const HealthView = {
  data() { return { sessions: [], timer: null }; },
  computed: {
    list() { return this.sessions.filter(s => s.site_id === state.siteId); },
    others() { return this.sessions.filter(s => s.site_id !== state.siteId); },
    ok() { return this.list.filter(s => s.state === 'online').length; },
    avg() { const l = this.list.map(s => s.avg_latency_ms).filter(x => x != null); return l.length ? Math.round(l.reduce((a, b) => a + b, 0) / l.length) : null; },
    errors() { return this.list.reduce((a, s) => a + s.errors, 0); },
    reconnects() { return this.list.reduce((a, s) => a + s.reconnects, 0); },
  },
  mounted() { this.load(); this.timer = setInterval(this.load, 3000); },
  unmounted() { clearInterval(this.timer); },
  methods: {
    fmtAgo,
    async load() { try { this.sessions = (await get('/api/health')).sessions; } catch (e) { /* ignore */ } },
    async reconnect(s) { try { await post(`/api/devices/${s.id}/reconnect`); toast('ok', 'Verbindung wird neu aufgebaut', s.name); } catch (e) { toastError(e); } },
    latCls(ms) { return ms == null ? '' : ms < 80 ? 'green' : ms < 250 ? 'orange' : 'red'; },
    stateText(s) { return { online: 'Verbunden', connecting: 'Verbinde …', offline: 'Getrennt', auth_error: 'Login fehlgeschlagen', pending: 'Wartet', stopped: 'Gestoppt' }[s] || s; },
    stateCls(s) { return { online: 'green', connecting: 'blue', offline: 'red', auth_error: 'red', pending: 'orange' }[s] || ''; },
    terminal(s) { state.drawerTab = 'terminal'; state.drawerDevice = s.id; },
  },
  template: `
  <div>
    <div class="grid grid-4 tiles mb">
      <div class="card stat"><div class="s-label">Verbunden</div><div class="s-value">{{ ok }}<small> / {{ list.length }}</small></div></div>
      <div class="card stat"><div class="s-label">Ø Antwortzeit</div><div class="s-value">{{ avg ?? '–' }}<small> ms</small></div></div>
      <div class="card stat"><div class="s-label">Fehler</div><div class="s-value">{{ errors }}</div></div>
      <div class="card stat"><div class="s-label">Neuverbindungen</div><div class="s-value">{{ reconnects }}</div></div>
    </div>
    <div class="card">
      <div class="table-wrap" style="padding:6px">
        <table class="tbl" v-if="list.length"><thead><tr><th>Access Point</th><th class="m-hide">Status</th><th>Antwortzeit</th><th class="m-hide">Verlauf</th><th class="m-hide">Seit</th><th class="m-hide">Abfrage</th><th class="num m-hide">Befehle</th><th class="num m-hide">Fehler</th><th class="m-hide">Hostkey</th><th></th></tr></thead>
          <tbody><tr v-for="s in list" :key="s.id">
            <td><div class="bold"><span class="dot m-only" :class="stateCls(s.state)" style="margin-right:8px"></span>{{ s.name }}</div><div class="tiny muted mono">{{ s.username }}@{{ s.ip }}</div></td>
            <td class="m-hide"><span class="row" style="gap:7px"><span class="dot" :class="stateCls(s.state)"></span>{{ stateText(s.state) }}</span>
              <div v-if="s.error && s.state !== 'online'" class="tiny" style="color:var(--red);max-width:220px">{{ s.error }}</div></td>
            <td><span class="badge" :class="latCls(s.latency_ms)">{{ s.latency_ms != null ? s.latency_ms + ' ms' : '–' }}</span><div class="tiny faint">Ø {{ s.avg_latency_ms ?? '–' }} ms</div></td>
            <td class="m-hide" style="width:130px"><spark :values="s.latencies" :height="28" :fill="false" color="var(--green)"/></td>
            <td class="small m-hide" style="white-space:nowrap">{{ s.connected_since ? fmtAgo(s.connected_since).replace('vor ', '') : '–' }}</td>
            <td class="small m-hide">{{ fmtAgo(s.last_poll) }}</td>
            <td class="num m-hide">{{ s.commands }}</td><td class="num m-hide">{{ s.errors }}</td>
            <td class="mono tiny m-hide" :title="s.host_key + ' · ' + (s.server_version || '')">{{ (s.host_key || '–').replace('SHA256:', '').slice(0, 12) }}</td>
            <td class="right" style="white-space:nowrap"><button class="btn ghost sm icon" title="Terminal" @click="terminal(s)"><icon name="terminal"/></button><button class="btn ghost sm icon" title="Neu verbinden" @click="reconnect(s)"><icon name="refresh"/></button></td>
          </tr></tbody></table>
        <empty v-else icon="terminal" title="Keine Verbindungen"/>
      </div>
    </div>
    <div class="small faint mt-s" v-if="others.length">+ {{ others.length }} in anderen Systemen</div>
  </div>`,
};

export const LogView = {
  data() { return { events: [], level: '', timer: null }; },
  computed: { list() { return this.events.filter(e => !this.level || e.level === this.level); } },
  mounted() { this.load(); this.timer = setInterval(this.load, 5000); },
  unmounted() { clearInterval(this.timer); },
  methods: {
    fmtDateTime,
    async load() { try { this.events = (await get(`/api/events?site_id=${state.siteId}`)).events; } catch (e) { /* ignore */ } },
    cls(l) { return { error: 'red', warn: 'orange', info: 'blue' }[l]; },
  },
  template: `
  <div>
    <div class="row mb"><seg v-model="level" :options="[{value:'',label:'Alle'},{value:'info',label:'Info'},{value:'warn',label:'Warnungen'},{value:'error',label:'Fehler'}]"/></div>
    <div class="card"><table class="tbl" v-if="list.length"><thead><tr><th class="t-time">Zeit</th><th class="m-hide" style="width:110px">Stufe</th><th>Ereignis</th></tr></thead>
      <tbody><tr v-for="e in list"><td class="small muted">{{ fmtDateTime(e.ts) }}</td><td class="m-hide"><span class="badge" :class="cls(e.level)">{{ {info:'Info',warn:'Warnung',error:'Fehler'}[e.level] }}</span></td>
        <td class="small"><span class="dot m-only" :class="cls(e.level)"></span> {{ e.msg }} <a v-if="e.device_id" class="link tiny" @click="state.drawerDevice = e.device_id">Gerät</a></td></tr></tbody></table>
      <empty v-else icon="log" title="Keine Ereignisse"/></div>
  </div>`,
};

export const SettingsView = {
  data() { return { s: null, nets: '', creds: [], saving: false, pw: { current: '', new: '', new2: '', err: '' } }; },
  mounted() { this.load(); },
  methods: {
    async load() {
      this.s = await get('/api/settings');
      this.nets = this.s.scan_networks.join(', ');
      this.creds = this.s.default_credentials.map(c => ({ ...c }));
    },
    async save() {
      this.saving = true;
      try {
        await put('/api/settings', {
          scan_networks: this.nets.split(/[,\s]+/).map(x => x.trim()).filter(Boolean),
          scan_interval: Number(this.s.scan_interval), poll_interval: Number(this.s.poll_interval),
          auto_apply: this.s.auto_apply, rollback_minutes: Number(this.s.rollback_minutes),
          default_credentials: this.creds.filter(c => c.username && c.password),
        });
        toast('ok', 'Gespeichert'); this.load();
      } catch (e) { toastError(e); } finally { this.saving = false; }
    },
    async changePw() {
      const p = this.pw; p.err = '';
      if (p.new !== p.new2) return (p.err = 'Passwörter stimmen nicht überein');
      try { await post('/api/auth/password', { current: p.current, new: p.new }); toast('ok', 'Passwort geändert'); this.pw = { current: '', new: '', new2: '', err: '' }; }
      catch (e) { p.err = e.message; }
    },
    setTheme,
  },
  template: `
  <div v-if="s" style="max-width:900px">
    <div class="card mb m-hide">
      <div class="setting"><div class="s-text"><div class="s-title">Design</div></div>
        <div class="s-ctrl"><seg :model-value="state.theme" @update:model-value="setTheme" :options="[{value:'auto',label:'Auto'},{value:'light',label:'Hell'},{value:'dark',label:'Dunkel'}]"/></div></div>
    </div>
    <div class="card mb">
      <div class="card-head"><h3>Geräteerkennung</h3></div>
      <div class="setting"><div class="s-text"><div class="s-title">Netze</div><div class="s-desc">Leer = automatisch{{ s.auto_networks?.length ? ' (' + s.auto_networks.join(', ') + ')' : '' }}</div></div>
        <div class="s-ctrl wide"><input class="input mono" v-model="nets" placeholder="192.168.1.0/24"></div></div>
      <div class="setting"><div class="s-text"><div class="s-title">Suchen alle</div></div>
        <div class="s-ctrl"><select class="input" v-model.number="s.scan_interval" style="width:150px"><option :value="60">1 Minute</option><option :value="300">5 Minuten</option><option :value="900">15 Minuten</option><option :value="3600">1 Stunde</option></select></div></div>
      <div class="setting" style="display:block"><div class="s-title">Zugangsdaten neuer APs</div><div class="s-desc mb">Werden der Reihe nach probiert.</div>
        <div v-for="(c, i) in creds" class="row mb cred"><input class="input" v-model="c.username" placeholder="Benutzer">
          <div class="c-pw"><password-input v-model="c.password"/></div><button class="btn ghost icon" @click="creds.splice(i, 1)"><icon name="trash"/></button></div>
        <button class="btn sm" @click="creds.push({username: 'admin', password: ''})"><icon name="plus"/>Hinzufügen</button></div>
    </div>
    <div class="card mb">
      <div class="card-head"><h3>Betrieb</h3></div>
      <div class="setting"><div class="s-text"><div class="s-title">Änderungen sofort anwenden</div><div class="s-desc">Sonst überträgst du sie von Hand.</div></div>
        <div class="s-ctrl"><toggle v-model="s.auto_apply"/></div></div>
      <div class="setting"><div class="s-text"><div class="s-title">Rollback-Zeit</div><div class="s-desc">Danach stellt ein unerreichbarer AP die letzte Konfiguration wieder her.</div></div>
        <div class="s-ctrl"><select class="input" v-model.number="s.rollback_minutes" style="width:150px"><option :value="2">2 Minuten</option><option :value="3">3 Minuten</option><option :value="5">5 Minuten</option><option :value="10">10 Minuten</option></select></div></div>
      <div class="setting"><div class="s-text"><div class="s-title">Status abfragen alle</div></div>
        <div class="s-ctrl"><select class="input" v-model.number="s.poll_interval" style="width:150px"><option :value="5">5 Sekunden</option><option :value="10">10 Sekunden</option><option :value="20">20 Sekunden</option><option :value="60">60 Sekunden</option></select></div></div>
      <div class="setting"><div class="spacer"></div><button class="btn primary" :disabled="saving" @click="save"><span v-if="saving" class="spinner sm white"></span>Speichern</button></div>
    </div>
    <div class="card mb">
      <div class="card-head"><h3>Konto</h3><span class="card-sub">{{ state.user }}</span></div>
      <div class="form-grid" style="padding:14px 20px 18px">
        <div class="field full"><label>Aktuelles Passwort</label><input class="input" type="password" v-model="pw.current" autocomplete="current-password"></div>
        <div class="field"><label>Neues Passwort</label><input class="input" type="password" v-model="pw.new" autocomplete="new-password"></div>
        <div class="field"><label>Wiederholen</label><input class="input" type="password" v-model="pw.new2" autocomplete="new-password"></div>
        <div class="full row"><span class="err-text">{{ pw.err }}</span><div class="spacer"></div><button class="btn" :disabled="!pw.current || !pw.new" @click="changePw">Passwort ändern</button></div>
      </div>
    </div>
  </div>`,
};
