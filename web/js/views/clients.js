import { state, get, post, toast, toastError, fmtRate, signalQuality } from '../core.js';

export const ClientsView = {
  data() { return { clients: [], q: '', ap: '', ssid: '', band: '', timer: null, ts: null, sort: 'rssi' }; },
  computed: {
    list() {
      const q = this.q.toLowerCase();
      let l = this.clients.filter(c => (!q || [c.mac, c.ip, c.ap_name, c.ssid].some(x => (x || '').toLowerCase().includes(q)))
        && (!this.ap || c.ap_id === this.ap) && (!this.ssid || c.ssid === this.ssid) && (!this.band || c.band === this.band));
      const s = this.sort;
      l = [...l].sort((a, b) => s === 'rssi' ? (b.rssi ?? -200) - (a.rssi ?? -200) : String(a[s] || '').localeCompare(String(b[s] || '')));
      return l;
    },
    aps() { const m = new Map(); this.clients.forEach(c => m.set(c.ap_id, c.ap_name)); state.devices.forEach(d => d.mac && m.set(d.id, d.name)); return [...m]; },
    ssids() { return [...new Set(this.clients.map(c => c.ssid).filter(Boolean))]; },
    quality() {
      const q = { 4: 0, 3: 0, 2: 0, 1: 0 };
      this.clients.forEach(c => { const s = signalQuality(c.rssi).q; if (s) q[s]++; });
      return q;
    },
    total() { return this.clients.length || 1; },
  },
  watch: { 'state.siteId'() { this.load(); } },
  mounted() { this.load(); this.timer = setInterval(this.load, 3000); },
  unmounted() { clearInterval(this.timer); },
  methods: {
    fmtRate, signalQuality,
    async load() { try { const r = await get(`/api/clients?site_id=${state.siteId}`); this.clients = r.clients; this.ts = r.ts; } catch (e) { /* ignore */ } },
    async kick(c) { try { await post(`/api/devices/${c.ap_id}/kick`, { mac: c.mac }); toast('ok', 'Client getrennt', c.mac); } catch (e) { toastError(e); } },
  },
  template: `
  <div>
    <div class="grid grid-4 mb">
      <div class="card stat"><div class="s-label">Clients gesamt</div><div class="s-value">{{ clients.length }}</div><div class="s-foot"><span class="live"><span class="dot green"></span>Live · alle 3 s</span></div></div>
      <div class="card stat" style="grid-column: span 3"><div class="s-label">Verbindungsqualität</div>
        <div class="row mt-s" style="height:12px;border-radius:99px;overflow:hidden;gap:2px;background:var(--bg-sunken)">
          <div :style="{flex: quality[4], background:'#28c840'}"></div><div :style="{flex: quality[3], background:'#7bd88f'}"></div>
          <div :style="{flex: quality[2], background:'var(--orange)'}"></div><div :style="{flex: quality[1], background:'var(--red)'}"></div></div>
        <div class="row small muted mt-s wrap" style="gap:16px">
          <span class="row" style="gap:6px"><span class="dot" style="background:#28c840"></span>Exzellent ≥ −60 dBm: <b>{{ quality[4] }}</b></span>
          <span class="row" style="gap:6px"><span class="dot" style="background:#7bd88f"></span>Gut ≥ −67: <b>{{ quality[3] }}</b></span>
          <span class="row" style="gap:6px"><span class="dot" style="background:var(--orange)"></span>Mittel ≥ −75: <b>{{ quality[2] }}</b></span>
          <span class="row" style="gap:6px"><span class="dot" style="background:var(--red)"></span>Schwach: <b>{{ quality[1] }}</b></span></div>
      </div>
    </div>
    <div class="row mb wrap">
      <div class="input-group" style="width:260px"><input class="input" v-model="q" placeholder="MAC, IP, AP, WLAN" style="padding-left:34px">
        <icon name="search" size="16" style="position:absolute;left:11px;top:10px;color:var(--text-3)"/></div>
      <select class="input" v-model="ap" style="width:180px"><option value="">Alle Access Points</option><option v-for="[id, n] in aps" :value="id">{{ n }}</option></select>
      <select class="input" v-model="ssid" style="width:170px"><option value="">Alle WLANs</option><option v-for="s in ssids" :value="s">{{ s }}</option></select>
      <seg v-model="band" :options="[{value:'',label:'Alle'},{value:'2.4',label:'2,4 GHz'},{value:'5',label:'5 GHz'}]"/>
    </div>
    <div class="card">
      <div class="table-wrap">
        <table class="tbl" v-if="list.length">
          <thead><tr><th @click="sort='mac'" style="cursor:pointer">Client</th><th @click="sort='ap_name'" style="cursor:pointer">Access Point</th><th @click="sort='ssid'" style="cursor:pointer">WLAN</th><th>Band</th>
            <th @click="sort='rssi'" style="cursor:pointer">Signal ▾</th><th class="num">SNR</th><th class="num">Tx / Rx</th><th>Standard</th><th>Verbunden</th><th></th></tr></thead>
          <tbody><tr v-for="c in list" :key="c.mac + c.ap_id">
            <td><div class="mono small bold">{{ c.mac }}</div><div class="tiny muted mono">{{ c.ip || 'keine IP' }}</div></td>
            <td><a class="link" @click="state.drawerDevice = c.ap_id">{{ c.ap_name }}</a></td>
            <td>{{ c.ssid }}<div class="tiny faint" v-if="c.vlan">VLAN {{ c.vlan }}</div></td>
            <td><span class="badge" :class="c.band === '5' ? 'blue' : ''">{{ c.band }} GHz</span><div class="tiny faint">Kanal {{ c.channel ?? '–' }}</div></td>
            <td><span class="row" style="gap:8px"><signal :rssi="c.rssi" show-label/><span class="badge" :class="signalQuality(c.rssi).cls">{{ signalQuality(c.rssi).label }}</span></span></td>
            <td class="num">{{ c.snr ?? '–' }} dB</td>
            <td class="num small">{{ fmtRate(c.tx_rate) }} / {{ fmtRate(c.rx_rate) }}</td>
            <td class="small">{{ c.phymode || '–' }}<div class="tiny faint">{{ c.auth_mode }}</div></td>
            <td class="small">{{ c.assoc_time || '–' }}</td>
            <td class="right"><button class="btn ghost sm" @click="kick(c)">Trennen</button></td>
          </tr></tbody>
        </table>
        <empty v-else icon="clients" title="Keine Clients verbunden" text="Sobald sich Geräte mit einem WLAN verbinden, erscheinen sie hier mit Live-Signalqualität."/>
      </div>
    </div>
  </div>`,
};
