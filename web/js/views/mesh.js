import { state, get, put, toast, toastError, fmtRate, signalQuality, RADIO_BAND_LABEL } from '../core.js';

export const MeshView = {
  data() { return { site: null, form: null, topo: null, saving: false, timer: null, details: {} }; },
  computed: {
    dirty() { return this.site && this.form && JSON.stringify(this.form) !== JSON.stringify(this.site.hive); },
    layout() {
      const t = this.topo; if (!t) return null;
      const byId = Object.fromEntries(t.nodes.map(n => [n.id, n]));
      const wl = t.links.filter(l => l.type === 'wireless' && l.to);
      const meshNodes = t.nodes.filter(n => n.role === 'mesh');
      const top = t.nodes.filter(n => n.role !== 'mesh');
      const parent = {};
      meshNodes.forEach(m => {
        const cands = wl.filter(l => l.from === m.id && byId[l.to]).sort((a, b) => (b.rssi ?? -99) - (a.rssi ?? -99));
        const p = cands.find(l => l.to === m.portal_id) || cands[0];
        // with 2.4 GHz backhaul there can be one link per band to the same AP
        parent[m.id] = p ? { to: p.to, links: ['5', '2.4', null].map(b => cands.find(l => l.to === p.to && (l.band || null) === b)).filter(Boolean) } : null;
      });
      const W = 200, colW = Math.max(top.length, meshNodes.length, 1) * W;
      const width = Math.max(colW, 600);
      const pos = {};
      top.forEach((n, i) => { pos[n.id] = { x: width / 2 - (top.length * W) / 2 + i * W + W / 2, y: 170 }; });
      meshNodes.forEach((n, i) => { pos[n.id] = { x: width / 2 - (meshNodes.length * W) / 2 + i * W + W / 2, y: 330 }; });
      const sw = { x: width / 2, y: 46 };
      const edges = [];
      top.forEach(n => { if (n.role === 'portal') edges.push({ x1: sw.x, y1: sw.y + 22, x2: pos[n.id].x, y2: pos[n.id].y - 34, type: 'wired' }); });
      meshNodes.forEach(n => {
        const p = parent[n.id];
        if (!p || !pos[p.to]) return;
        const e = { x1: pos[p.to].x, y1: pos[p.to].y + 34, x2: pos[n.id].x, y2: pos[n.id].y - 34, type: 'wireless' };
        // labels sit closer to the mesh point, so neighbouring ones do not overlap
        const lx = e.x1 + (e.x2 - e.x1) * .7, ly = p.links.length > 1 ? (e.y1 + e.y2) / 2 + 3 : (e.y1 + e.y2) / 2 + 10;
        e.labels = p.links.map((l, i) => ({ x: lx, y: ly + (i - (p.links.length - 1) / 2) * 25, band: RADIO_BAND_LABEL[l.band], rssi: l.rssi, rate: l.tx_rate }));
        edges.push(e);
      });
      return { width, height: meshNodes.length ? 410 : 250, pos, sw, edges, nodes: t.nodes };
    },
    wirelessLinks() {
      const t = this.topo; if (!t) return [];
      const name = id => (t.nodes.find(n => n.id === id) || {}).name;
      return t.links.filter(l => l.type === 'wireless').map(l => ({ ...l, fromName: name(l.from), toName: name(l.to) || l.to_mac }));
    },
    wiredLinks() {
      const t = this.topo; if (!t) return [];
      const name = id => (t.nodes.find(n => n.id === id) || {}).name;
      return t.links.filter(l => l.type === 'wired').map(l => ({ ...l, fromName: name(l.from), toName: name(l.to) || l.to_mac }));
    },
    // APs that would lose their only connection with the settings in the form
    stranded() {
      if (!this.dirty || !this.topo) return [];
      const { backhaul, mesh_24ghz } = this.form;
      const cut = backhaul === 'lan' ? ['2.4', '5'] : mesh_24ghz ? [] : ['2.4'];
      return this.topo.nodes.filter(n => {
        const bands = this.topo.links.filter(l => l.type === 'wireless' && l.from === n.id).map(l => l.band);
        return n.role === 'mesh' && bands.length && bands.every(b => cut.includes(b));
      }).map(n => n.name);
    },
  },
  watch: { 'state.siteId'() { this.load(); } },
  mounted() { this.load(); this.timer = setInterval(this.loadTopo, 5000); },
  unmounted() { clearInterval(this.timer); },
  methods: {
    fmtRate, signalQuality, bandLabel: b => RADIO_BAND_LABEL[b],
    async load() {
      if (!state.siteId) return;
      this.site = await get(`/api/sites/${state.siteId}`);
      this.form = JSON.parse(JSON.stringify(this.site.hive));
      this.loadTopo();
    },
    async loadTopo() { try { this.topo = await get(`/api/topology?site_id=${state.siteId}`); } catch (e) { /* ignore */ } },
    async save() {
      this.saving = true;
      try {
        await put(`/api/sites/${state.siteId}`, { hive: this.form });
        toast('ok', 'Mesh-Einstellungen gespeichert', 'Mesh-Points werden zuerst, danach die Portale aktualisiert.');
        this.load();
      } catch (e) { toastError(e); } finally { this.saving = false; }
    },
    nodeColor(n) { return n.state === 'online' ? (n.role === 'mesh' ? 'var(--accent)' : 'var(--green)') : 'var(--red)'; },
    open(id) { state.drawerDevice = id; },
  },
  template: `
  <div v-if="site && form">
    <div class="grid" style="grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr)">
      <div class="card">
        <div class="card-head"><h3>Topologie</h3><span class="live"><span class="dot green"></span>Live</span><div class="spacer"></div>
          <span class="row small muted" style="gap:14px"><span class="row" style="gap:6px"><svg width="22" height="4"><line x1="0" y1="2" x2="22" y2="2" stroke="var(--text-3)" stroke-width="2"/></svg>LAN</span>
          <span class="row" style="gap:6px"><svg width="22" height="4"><line x1="0" y1="2" x2="22" y2="2" stroke="var(--accent)" stroke-width="2" stroke-dasharray="4 3"/></svg>WLAN-Mesh</span></span></div>
        <div style="padding:10px 12px 14px;overflow-x:auto">
          <svg v-if="layout && layout.nodes.length" class="topo" :viewBox="'0 0 ' + layout.width + ' ' + layout.height" :style="{minWidth: Math.min(layout.width, 900) + 'px'}">
            <g v-for="e in layout.edges"><line :x1="e.x1" :y1="e.y1" :x2="e.x2" :y2="e.y2" :class="e.type"/>
              <g v-for="l in e.labels || []"><rect :x="l.x - 68" :y="l.y - 11" width="136" height="22" rx="11" fill="var(--bg-elev)" stroke="var(--border-strong)"/>
                <text :x="l.x" :y="l.y + 4" text-anchor="middle" font-size="10" font-weight="600" :style="{fill: 'var(--' + (signalQuality(l.rssi).cls || 'text-2') + ')'}">{{ l.band ? l.band + ' · ' : '' }}{{ l.rssi }} dBm · {{ l.rate ? Math.round(l.rate) : '–' }}M</text></g></g>
            <g><rect :x="layout.sw.x - 70" :y="layout.sw.y - 22" width="140" height="44" rx="12" class="node-box"/>
              <text :x="layout.sw.x" :y="layout.sw.y + 5" text-anchor="middle" font-size="13" font-weight="650">LAN / Switch</text></g>
            <g v-for="n in layout.nodes" :key="n.id" style="cursor:pointer" @click="open(n.id)">
              <rect :x="layout.pos[n.id].x - 82" :y="layout.pos[n.id].y - 34" width="164" height="68" rx="14" class="node-box"/>
              <circle :cx="layout.pos[n.id].x - 62" :cy="layout.pos[n.id].y - 8" r="5" :fill="nodeColor(n)"/>
              <text :x="layout.pos[n.id].x - 50" :y="layout.pos[n.id].y - 4" font-size="13" font-weight="650">{{ n.name.length > 15 ? n.name.slice(0, 14) + '…' : n.name }}</text>
              <text :x="layout.pos[n.id].x - 68" :y="layout.pos[n.id].y + 16" class="t2">{{ n.role === 'portal' ? 'Portal (LAN)' : n.role === 'mesh' ? 'Mesh-Point' : 'Unbekannt' }} · {{ n.clients }} Clients</text>
            </g>
          </svg>
          <div v-else class="muted small center" style="padding:60px 0">Noch keine Access Points in diesem System.</div>
        </div>
      </div>

      <div class="card">
        <div class="card-head"><icon name="mesh" size="18" style="color:var(--accent)"/><h3>Hive</h3><div class="spacer"></div><span class="card-sub">gemeinsame Gruppe aller APs</span></div>
        <div style="padding:14px 20px 18px" class="col">
          <div class="form-grid">
            <div class="field"><label>Hive-Name</label><input class="input" v-model="form.name"></div>
            <div class="field"><label>Hive-Passwort</label><password-input v-model="form.password" generate/></div>
          </div>
          <div class="label mt-s">Backhaul – Verbindung der Access Points untereinander</div>
          <div class="choice" :class="{on: form.backhaul==='auto'}" @click="form.backhaul='auto'"><div class="c-ico"><icon name="mesh"/></div>
            <div><div class="c-title">LAN + WLAN-Mesh <span class="badge blue">Empfohlen</span></div><div class="c-desc">APs mit Kabel sind Portale, APs ohne Kabel verbinden sich per 5 GHz zum nächsten Portal.</div></div></div>
          <div class="choice" :class="{on: form.backhaul==='lan'}" @click="form.backhaul='lan'"><div class="c-ico"><icon name="cable"/></div>
            <div><div class="c-title">Nur LAN</div><div class="c-desc">Kein Funk-Backhaul. 5 GHz exklusiv für Clients – jeder AP braucht ein Kabel.</div></div></div>
          <div class="choice" :class="{on: form.backhaul==='mesh'}" @click="form.backhaul='mesh'"><div class="c-ico"><icon name="radio"/></div>
            <div><div class="c-title">WLAN-Mesh dediziert</div><div class="c-desc">5 GHz ausschließlich als Funkstrecke zwischen APs (Richtfunk/Bridge), Clients über 2,4 GHz.</div></div></div>
          <div class="setting" style="padding:12px 0 0;border-top:0" v-if="form.backhaul !== 'lan'"><div class="s-text"><div class="s-title">Mesh auch über 2,4 GHz</div><div class="s-desc">Zusätzliche Funkstrecke mit mehr Reichweite, falls 5 GHz nicht durchkommt. Teilt sich die Sendezeit mit den 2,4-GHz-Clients. Die APs müssen dafür auf demselben 2,4-GHz-Kanal funken, am besten fest einstellen unter <b>WLANs → Funk</b>.</div></div>
            <div class="s-ctrl"><toggle v-model="form.mesh_24ghz"/></div></div>
          <div class="setting" style="padding:12px 0 0;border-top:0" v-if="form.backhaul === 'auto' || (form.backhaul === 'mesh' && form.mesh_24ghz)"><div class="s-text"><div class="s-title">Mesh-Failover</div><div class="s-desc">Fällt das Kabel eines Portals aus, verbindet es sich automatisch per Funk.</div></div>
            <div class="s-ctrl"><toggle v-model="form.mesh_failover"/></div></div>
          <div v-if="dirty" class="banner warn" style="padding:10px 14px"><div class="small">Änderungen am Hive werden auf alle APs übertragen. Mesh-Points werden zuerst umgestellt; kurze Unterbrechungen sind möglich. Ein Rollback-Schutz stellt unerreichbare APs automatisch wieder her.</div></div>
          <div v-if="stranded.length" class="banner warn" style="padding:10px 14px"><div class="small"><b>{{ stranded.join(', ') }}</b> {{ stranded.length > 1 ? 'sind' : 'ist' }} nur über die Funkstrecke verbunden, die du gerade abschaltest, und danach nicht mehr erreichbar. Der Rollback-Schutz hilft dann nicht. Schließe vorher ein LAN-Kabel an.</div></div>
          <div class="row" v-if="dirty"><div class="spacer"></div><button class="btn" @click="form = JSON.parse(JSON.stringify(site.hive))">Verwerfen</button>
            <button class="btn primary" :disabled="saving" @click="save"><span v-if="saving" class="spinner sm white"></span>Speichern & anwenden</button></div>
        </div>
      </div>
    </div>

    <div class="card mt">
      <div class="card-head"><h3>Funk-Verbindungen zwischen Access Points</h3><span class="live"><span class="dot green"></span>Live</span></div>
      <div class="table-wrap" style="padding:6px">
        <table class="tbl" v-if="wirelessLinks.length"><thead><tr><th>Von</th><th>Zu</th><th>Signal</th><th class="num">SNR</th><th class="num">Tx / Rx</th><th>Kanal</th><th>Status</th><th>Verbunden</th></tr></thead>
          <tbody><tr v-for="l in wirelessLinks">
            <td class="bold">{{ l.fromName }}</td><td>{{ l.toName }}</td>
            <td><span class="row" style="gap:8px"><signal :rssi="l.rssi" show-label/><span class="badge" :class="signalQuality(l.rssi).cls">{{ signalQuality(l.rssi).label }}</span></span></td>
            <td class="num">{{ l.snr ?? '–' }} dB</td><td class="num small">{{ fmtRate(l.tx_rate) }} / {{ fmtRate(l.rx_rate) }}</td>
            <td>{{ l.channel ?? '–' }}<div v-if="bandLabel(l.band)" class="tiny faint">{{ bandLabel(l.band) }}</div></td><td><span class="badge">{{ l.state || '–' }}</span></td><td class="small">{{ l.conn_time || '' }}</td></tr></tbody></table>
        <div v-else class="muted small" style="padding:18px 14px">Keine Funkverbindungen – alle Access Points sind per LAN verbunden{{ form.backhaul === 'lan' ? ' (Funk-Backhaul ist deaktiviert)' : '' }}.</div>
      </div>
    </div>

    <div class="card mt" v-if="wiredLinks.length">
      <div class="card-head"><h3>Hive-Nachbarn über LAN</h3></div>
      <div class="table-wrap" style="padding:6px">
        <table class="tbl"><thead><tr><th>Access Point</th><th>Nachbar</th><th>Schnittstelle</th><th>IP</th></tr></thead>
          <tbody><tr v-for="l in wiredLinks"><td class="bold">{{ l.fromName }}</td><td>{{ l.toName }}</td><td class="mono small">{{ l.ifname }}</td><td class="mono small">{{ l.ip || '–' }}</td></tr></tbody></table>
      </div>
    </div>
  </div>`,
};
