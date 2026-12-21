import { state, get, post, fmtAgo, fmtTime, fmtUptime, toastError, watchJob } from '../core.js';

export const DashboardView = {
  data() { return { ov: null, timer: null, adoptingAll: false }; },
  computed: {
    devices() { return this.ov ? this.ov.devices.filter(d => d.mac) : []; },
    online() { return this.devices.filter(d => d.state === 'online').length; },
    histValues() { return (this.ov?.history || []).map(h => h.clients); },
    histMax() { return Math.max(4, ...this.histValues); },
    factory() { return state.discovered.filter(d => d.status === 'factory' && d.default_login); },
    pending() { return this.devices.filter(d => d.config_dirty && !d.busy).length; },
    status() {
      if (!this.devices.length) return { cls: 'orange', text: 'Noch keine Access Points' };
      const bad = this.devices.length - this.online;
      if (bad) return { cls: 'red', text: `${bad} ${bad === 1 ? 'AP' : 'APs'} offline` };
      if (this.pending) return { cls: 'orange', text: 'Änderungen stehen aus' };
      return { cls: 'green', text: 'Alles in Ordnung' };
    },
  },
  watch: { 'state.siteId'() { this.load(); } },
  mounted() { this.load(); this.timer = setInterval(this.load, 5000); },
  unmounted() { clearInterval(this.timer); },
  methods: {
    fmtAgo, fmtTime, fmtUptime,
    async load() {
      if (!state.siteId) return;
      try {
        this.ov = await get(`/api/overview?site_id=${state.siteId}`);
      } catch (e) { /* ignore transient */ }
    },
    async adoptAll() {
      this.adoptingAll = true;
      try {
        for (const d of this.factory) {
          const r = await post('/api/discovery/adopt', { ip: d.ip, site_id: state.siteId });
          watchJob(r.job);
        }
      } catch (e) { toastError(e, 'Übernehmen fehlgeschlagen'); } finally { this.adoptingAll = false; }
    },
    open(d) { state.drawerDevice = d.id; },
    radioText(d, r) { const x = d.radios?.[r]; return x && x.channel ? `Kanal ${x.channel}` : '–'; },
    evIcon(l) { return { error: 'alert', warn: 'alert', info: 'info' }[l] || 'info'; },
    evCls(l) { return { error: 'red', warn: 'orange', info: 'blue' }[l] || 'blue'; },
  },
  template: `
  <div v-if="!ov" class="row" style="padding:40px;justify-content:center"><span class="spinner"></span></div>
  <div v-else>
    <div class="row mb" style="gap:10px"><span class="dot pulse" :class="status.cls"></span><span class="bold">{{ status.text }}</span></div>

    <div v-if="factory.length" class="banner mb">
      <div class="b-ico"><icon name="sparkle"/></div>
      <div style="flex:1"><div class="bold">{{ factory.length }} neue{{ factory.length === 1 ? 'r' : '' }} Access Point{{ factory.length === 1 ? '' : 's' }} gefunden</div>
</div>
      <button class="btn m-hide" @click="navigate('devices')">Ansehen</button>
      <button class="btn primary" :disabled="adoptingAll" @click="adoptAll"><span v-if="adoptingAll" class="spinner sm white"></span>Alle übernehmen</button>
    </div>

    <div class="grid grid-4 tiles">
      <div class="card stat click" @click="navigate('devices')"><div class="s-label">Access Points</div>
        <div class="s-icon" style="background:var(--accent-soft);color:var(--accent)"><icon name="ap"/></div>
        <div class="s-value">{{ online }}<small> / {{ devices.length }}</small></div><div class="s-foot">online</div></div>
      <div class="card stat click" @click="navigate('network', {tab: 'clients'})"><div class="s-label">Clients</div>
        <div class="s-icon" style="background:var(--green-soft);color:var(--green)"><icon name="clients"/></div>
        <div class="s-value">{{ ov.clients }}</div><div class="s-foot">{{ ov.clients_by_band['5'] }} × 5 GHz · {{ ov.clients_by_band['2.4'] }} × 2,4 GHz</div></div>
      <div class="card stat click" @click="navigate('wifi')"><div class="s-label">WLANs</div>
        <div class="s-icon" style="background:rgba(142,92,247,.12);color:var(--purple)"><icon name="wifi"/></div>
        <div class="s-value">{{ ov.wifi.filter(w => w.enabled).length }}</div><div class="s-foot">aktiv</div></div>
      <div class="card stat click" @click="navigate('speedtest')"><div class="s-label">Speedtest</div>
        <div class="s-icon" style="background:var(--orange-soft);color:var(--orange)"><icon name="speed"/></div>
        <div class="s-value go">Starten</div><div class="s-foot">WLAN live messen</div></div>
    </div>

    <div class="grid split mt">
      <div class="card">
        <div class="card-head"><h3>Clients</h3><div class="spacer"></div><span v-if="histValues.length > 1" class="card-sub">letzte {{ Math.round(histValues.length * 30 / 60) }} min</span></div>
        <div style="padding: 12px 20px 18px">
          <spark v-if="histValues.length > 1" :values="histValues" :height="150" :max="histMax"/>
          <div v-else class="muted small" style="height:150px;display:grid;place-items:center">Noch keine Daten</div>
        </div>
      </div>
      <div class="card">
        <div class="card-head"><h3>WLANs</h3><div class="spacer"></div><a class="link small" @click="navigate('wifi')">Alle</a></div>
        <div style="padding:8px 20px 16px">
          <div v-if="!ov.wifi.length" class="muted small" style="padding:20px 0">Noch kein WLAN angelegt.</div>
          <div v-for="w in ov.wifi" :key="w.id" class="row" style="padding:9px 0;border-bottom:1px solid var(--border)">
            <icon name="wifi" size="18" :style="{color: w.enabled ? 'var(--accent)' : 'var(--text-3)'}"/>
            <div style="flex:1;min-width:0"><div class="bold ellipsis">{{ w.ssid }}</div><div class="tiny muted">{{ SECURITY_LABEL[w.security] }}{{ w.vlan ? ' · VLAN ' + w.vlan : '' }}</div></div>
            <span class="badge" title="Clients"><icon name="clients" size="13"/>{{ ov.clients_by_ssid[w.ssid] || 0 }}</span>
          </div>
        </div>
      </div>
    </div>

    <div class="grid split mt">
      <div class="card">
        <div class="card-head"><h3>Access Points</h3><div class="spacer"></div><a class="link small" @click="navigate('devices')">Alle</a></div>
        <div class="table-wrap" style="padding: 6px 6px 8px">
          <table class="tbl"><thead><tr><th>Name</th><th>Status</th><th>Uplink</th><th class="m-hide">2,4 GHz</th><th class="m-hide">5 GHz</th><th class="num">Clients</th></tr></thead>
          <tbody>
            <tr v-for="d in devices" :key="d.id" class="click" @click="open(d)">
              <td><div class="name-cell"><div class="ap-ico" :class="{online: d.state==='online', offline: d.state!=='online'}"></div><div><div class="n">{{ d.name }}</div><div class="s">{{ d.ip }}</div></div></div></td>
              <td><state-badge :state="d.state" :busy="d.busy"/></td>
              <td><span v-if="d.mesh.is_portal" class="badge"><icon name="cable" size="12"/> LAN</span>
                  <span v-else-if="d.mesh.uplink_wireless" class="badge blue"><icon name="mesh" size="12"/> Mesh</span><span v-else class="faint">–</span></td>
              <td class="small m-hide">{{ radioText(d, 'wifi0') }}</td><td class="small m-hide">{{ radioText(d, 'wifi1') }}</td>
              <td class="num bold">{{ d.clients }}</td>
            </tr>
            <tr v-if="!devices.length"><td colspan="6" class="center muted" style="padding:28px">Noch keine Access Points. <a class="link" @click="navigate('devices')">Geräte suchen</a></td></tr>
          </tbody></table>
        </div>
      </div>
      <div class="card">
        <div class="card-head"><h3>Ereignisse</h3><div class="spacer"></div><a class="link small" @click="navigate('log')">Alle</a></div>
        <div style="padding:8px 20px 14px;max-height:380px;overflow:auto">
          <div v-for="e in ov.events" class="row" style="align-items:flex-start;padding:8px 0;border-bottom:1px solid var(--border)">
            <span class="dot" :class="evCls(e.level)" style="margin-top:6px"></span>
            <div style="flex:1;min-width:0"><div class="small">{{ e.msg }}</div><div class="tiny faint">{{ fmtAgo(e.ts) }}</div></div>
          </div>
          <div v-if="!ov.events.length" class="muted small">Keine Ereignisse.</div>
        </div>
      </div>
    </div>
  </div>`,
};
