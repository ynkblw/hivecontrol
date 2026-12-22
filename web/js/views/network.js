import { state, get, put, post, navigate, toast, toastError, refreshSites, fmtRate, signalQuality, RADIO_BAND_LABEL } from '../core.js';

// ------------------------------------------------------------------ common channels
async function tune() {
  try { await post(`/api/sites/${state.siteId}/tune`); await refreshSites(); } catch (e) { toastError(e, 'Abstimmung nicht möglich'); }
}

// Tells when the cables may go. Shown on every page while a new system is being set up.
export const TuneBanner = {
  props: { tuning: Object },
  data() { return { seen: Number(localStorage.getItem('hc.tuned')) || 0 }; },
  computed: {
    busy() { return ['waiting', 'scan', 'apply'].includes(this.tuning?.phase); },
    show() { const t = this.tuning; return t && (this.busy || (t.at > this.seen && Date.now() / 1000 - t.at < 86400)); },
    title() { return this.busy ? 'LAN-Kabel noch dranlassen' : this.tuning.phase === 'done' ? 'Kanäle abgestimmt' : 'Kanäle nicht abgestimmt'; },
    text() {
      const t = this.tuning;
      switch (t.phase) {
        case 'waiting': return 'Gleich suchen die APs gemeinsam die besten Kanäle.';
        case 'scan': return `Kanäle werden gemessen${t.steps ? ` (${t.step} von ${t.steps})` : ''} …`;
        case 'apply': return 'Kanäle werden übernommen …';
        case 'done': return `${[t.band24 && `2,4 GHz: ${t.band24}`, t.band5 && `5 GHz: ${t.band5}`].filter(Boolean).join(' · ')}. Kabel können jetzt ab, mindestens ein AP bleibt am LAN.`;
        default: return t.message;
      }
    },
  },
  methods: { tune, close() { this.seen = this.tuning.at; localStorage.setItem('hc.tuned', this.seen); } },
  template: `
  <div v-if="show" class="banner mb tune" :class="{warn: tuning.phase === 'failed'}" role="status">
    <span v-if="busy" class="spinner"></span><div v-else class="b-ico"><icon :name="tuning.phase === 'done' ? 'check' : 'alert'"/></div>
    <div class="t-main"><div class="bold">{{ title }}</div><div class="small muted">{{ text }}</div></div>
    <button v-if="tuning.phase === 'failed'" class="btn" @click="tune">Erneut</button>
    <button v-if="!busy" class="btn ghost icon" aria-label="Schließen" @click="close"><icon name="close"/></button>
  </div>`,
};

// ------------------------------------------------------------------ topology
const AP_W = 246, LAN_W = 96, GAP_X = 50, GAP_Y = 22, ROW = 34, ROW_GAP = 6, INDENT = 20, MAX_CLIENTS = 6;

export const Topology = {
  props: { topo: Object, clients: Array },
  emits: ['client'],
  data() { return { width: 0, open: {} }; },
  mounted() {
    this.ro = new ResizeObserver(e => { this.width = Math.floor(e[0].contentRect.width); });
    this.ro.observe(this.$refs.box);
  },
  unmounted() { this.ro.disconnect(); },
  computed: {
    // LAN -> portals -> mesh points -> … ; clients hang below their AP
    tree() {
      const byAp = {};
      this.clients.forEach(c => (byAp[c.ap_id] = byAp[c.ap_id] || []).push(c));
      const ap = {};
      this.topo.nodes.forEach(n => {
        const all = (byAp[n.id] || []).sort((a, b) => (b.rssi ?? -200) - (a.rssi ?? -200));
        const shown = this.open[n.id] || all.length <= MAX_CLIENTS + 1 ? all : all.slice(0, MAX_CLIENTS);
        const leaves = shown.map(c => ({ kind: 'client', key: `${n.id}-${c.mac}`, c }));
        if (all.length > MAX_CLIENTS + 1) leaves.push({ kind: 'more', key: `${n.id}-more`, ap: n.id, text: this.open[n.id] ? 'Weniger' : `${all.length - shown.length} weitere` });
        ap[n.id] = { kind: 'ap', key: n.id, n, count: all.length, leaves, children: [], links: n.uplink?.links || [] };
      });
      const root = { kind: 'lan', key: 'lan', leaves: [], children: [] };
      // a parent chain that does not end at the LAN (contradicting reports) falls back to the LAN
      const rooted = id => { const seen = new Set(); while (ap[id]?.n.uplink) { if (seen.has(id)) return false; seen.add(id); id = ap[id].n.uplink.to; } return true; };
      this.topo.nodes.forEach(n => { (n.uplink && ap[n.uplink.to] && rooted(n.id) ? ap[n.uplink.to] : root).children.push(ap[n.id]); });
      const rank = x => (x.n.state !== 'online' ? 2 : x.n.role === 'portal' ? 0 : 1);
      root.children.sort((a, b) => rank(a) - rank(b));
      return root;
    },
    depth() { const d = x => 1 + Math.max(0, ...x.children.map(d)); return d(this.tree) - 1; },
    wide() { return this.width >= LAN_W + this.depth * (AP_W + GAP_X); },
    layout() {
      const nodes = [], edges = [];
      const headH = x => (x.kind === 'lan' ? 44 : 54 + Math.max(0, x.links.length - 1) * 17);
      const leavesH = x => x.leaves.length * (ROW + ROW_GAP);
      const cls = x => (x.kind !== 'ap' ? 'leaf' : x.n.state !== 'online' ? 'off' : x.links.length ? 'wireless' : 'wired');
      const elbow = (x1, y1, x2, y2) => { const r = Math.min(10, Math.abs(y2 - y1), Math.abs(x2 - x1)); return `M${x1} ${y1}V${y2 - r}Q${x1} ${y2} ${x1 + r} ${y2}H${x2}`; };
      const put = (x, left, top, w) => { nodes.push({ ...x, x: left, y: top, w, h: x.kind === 'client' || x.kind === 'more' ? ROW : headH(x) }); };
      // every line starts where the one before it bends off, so half transparent strokes never overlap
      const leaves = (x, left, top, w) => {
        let from = top + headH(x);
        x.leaves.forEach((l, i) => {
          const y = top + headH(x) + ROW_GAP + i * (ROW + ROW_GAP), mid = y + ROW / 2;
          put(l, left + INDENT, y, w - INDENT);
          edges.push({ d: elbow(left + 10, from, left + INDENT, mid), cls: 'leaf' });
          from = mid - 10;
        });
        return from;
      };

      if (this.wide) {                        // columns from left to right
        const w = Math.min(300, Math.floor((this.width - LAN_W) / this.depth - GAP_X));
        const place = (x, left, top, own) => {
          put(x, left, top, own); leaves(x, left, top, own);
          const cl = left + own + GAP_X, mid = left + own + GAP_X / 2;
          let y = top, from = top + 22;
          x.children.forEach((c, i) => {
            edges.push({ cls: cls(c), d: i ? elbow(mid, from, cl, y + 22) : `M${left + own} ${from}H${cl}` });
            if (i) from = y + 12;
            y += place(c, cl, y, w) + GAP_Y;
          });
          return Math.max(headH(x) + leavesH(x), y - GAP_Y - top);
        };
        return { nodes, edges, height: place(this.tree, 0, 1, LAN_W) + 2 };
      }
      let y = 1;                              // indented list for narrow screens
      const place = (x, left) => {
        const top = y, w = this.width - left - 1;
        put(x, left, top, x.kind === 'lan' ? Math.min(w, LAN_W) : w);
        let from = leaves(x, left, top, w);
        y += headH(x) + leavesH(x) + 12;
        x.children.forEach(c => { edges.push({ cls: cls(c), d: elbow(left + 10, from, left + INDENT, y + 22) }); from = y + 12; place(c, left + INDENT); });
      };
      place(this.tree, 0);
      return { nodes, edges, height: y };
    },
  },
  methods: {
    bandLabel: b => RADIO_BAND_LABEL[b] || 'Funk',
    dot(n) { return n.state !== 'online' ? 'red' : n.role === 'mesh' ? 'blue' : 'green'; },
    sub(n) {
      if (n.state !== 'online') return 'Nicht erreichbar';
      const ch = [n.channel24, n.channel5].filter(Boolean);
      return ch.length ? `Kanal ${ch.join(' / ')}` : 'Funk aus';
    },
    openAp(n) { state.drawerDevice = n.id; },
  },
  template: `
  <div ref="box" class="topo" :style="{height: layout.height + 'px'}">
    <template v-if="width">
      <svg :width="width" :height="layout.height" aria-hidden="true"><path v-for="(e, i) in layout.edges" :key="i" :d="e.d" :class="e.cls"/></svg>
      <component v-for="x in layout.nodes" :key="x.key" :is="x.kind === 'lan' ? 'div' : 'button'" class="t-node" :class="x.kind"
        :style="{transform: 'translate(' + x.x + 'px,' + x.y + 'px)', width: x.w + 'px', height: x.h + 'px'}"
        @click="x.kind === 'ap' ? openAp(x.n) : x.kind === 'client' ? $emit('client', x.c) : x.kind === 'more' ? (open[x.ap] = !open[x.ap]) : null">
        <template v-if="x.kind === 'lan'"><icon name="cable" size="16"/>LAN</template>
        <template v-else-if="x.kind === 'ap'">
          <span class="dot" :class="dot(x.n)"></span>
          <span class="t-main"><span class="t-name">{{ x.n.name }}</span>
            <span v-if="!x.links.length" class="t-sub">{{ sub(x.n) }}</span>
            <span v-for="l in x.links" class="t-sub">{{ bandLabel(l.band) }} · {{ l.rssi }} dBm · {{ l.tx_rate ? Math.round(l.tx_rate) : '–' }}M</span></span>
          <span v-if="x.count" class="badge" :title="x.count + ' Clients'"><icon name="clients" size="13"/>{{ x.count }}</span>
        </template>
        <template v-else-if="x.kind === 'client'">
          <icon name="phone" size="15"/><span class="t-main t-client">{{ x.c.ip || x.c.mac }}</span>
          <span class="t-sub">{{ bandLabel(x.c.band) }}</span><signal :rssi="x.c.rssi"/>
        </template>
        <template v-else>{{ x.text }}</template>
      </component>
    </template>
  </div>`,
};

// ------------------------------------------------------------------ clients
const ClientsTab = {
  props: { clients: Array },
  emits: ['client'],
  data() { return { q: '', ap: '', ssid: '', band: '', sort: 'rssi' }; },
  computed: {
    list() {
      const q = this.q.toLowerCase(), s = this.sort;
      return this.clients
        .filter(c => (!q || [c.mac, c.ip, c.ap_name, c.ssid].some(x => (x || '').toLowerCase().includes(q)))
          && (!this.ap || c.ap_id === this.ap) && (!this.ssid || c.ssid === this.ssid) && (!this.band || c.band === this.band))
        .sort((a, b) => s === 'rssi' ? (b.rssi ?? -200) - (a.rssi ?? -200) : String(a[s] || '').localeCompare(String(b[s] || '')));
    },
    aps() { return state.devices.filter(d => d.mac).map(d => [d.id, d.name]); },
    ssids() { return [...new Set(this.clients.map(c => c.ssid).filter(Boolean))]; },
  },
  methods: { fmtRate, signalQuality },
  template: `
  <div>
    <div class="row mb wrap">
      <search-input v-model="q" placeholder="Client, AP oder WLAN"/>
      <select class="input auto m-hide" v-model="ap"><option value="">Alle APs</option><option v-for="[id, n] in aps" :value="id">{{ n }}</option></select>
      <select class="input auto m-hide" v-model="ssid"><option value="">Alle WLANs</option><option v-for="s in ssids" :value="s">{{ s }}</option></select>
      <seg v-model="band" :options="[{value:'',label:'Alle'},{value:'2.4',label:'2,4 GHz'},{value:'5',label:'5 GHz'}]"/>
    </div>
    <div class="card">
      <div class="table-wrap">
        <table class="tbl" v-if="list.length">
          <thead><tr><th class="sort" @click="sort='ip'">Client</th><th class="sort m-hide" @click="sort='ap_name'">Access Point</th><th class="sort m-hide" @click="sort='ssid'">WLAN</th><th class="m-hide">Band</th>
            <th class="sort" @click="sort='rssi'">Signal</th><th class="num m-hide">Tx / Rx</th><th class="m-hide">Verbunden</th></tr></thead>
          <tbody><tr v-for="c in list" :key="c.mac + c.ap_id" class="click" @click="$emit('client', c)">
            <td><div class="bold">{{ c.ip || 'Keine IP' }}</div><div class="tiny muted mono">{{ c.mac }}</div><div class="tiny muted m-only">{{ c.ap_name }} · {{ c.ssid }}</div></td>
            <td class="m-hide">{{ c.ap_name }}</td>
            <td class="m-hide">{{ c.ssid }}</td>
            <td class="m-hide"><span class="badge" :class="c.band === '5' ? 'blue' : ''">{{ RADIO_BAND_LABEL[c.band] }}</span></td>
            <td><signal :rssi="c.rssi" show-label/></td>
            <td class="num small m-hide">{{ fmtRate(c.tx_rate) }} / {{ fmtRate(c.rx_rate) }}</td>
            <td class="small m-hide">{{ c.assoc_time || '–' }}</td>
          </tr></tbody>
        </table>
        <empty v-else icon="clients" :title="clients.length ? 'Kein Treffer' : 'Keine Clients verbunden'"/>
      </div>
    </div>
  </div>`,
};

// ------------------------------------------------------------------ mesh & hive settings
const MeshTab = {
  props: { topo: Object },
  emits: ['saved'],
  data() { return { site: null, form: null, saving: false, confirm: false }; },
  computed: {
    dirty() { return this.site && this.form && JSON.stringify(this.form) !== JSON.stringify(this.site.hive); },
    names() { return Object.fromEntries((this.topo?.nodes || []).map(n => [n.id, n.name])); },
    links() {
      const l = (this.topo?.links || []).map(x => ({ ...x, fromName: this.names[x.from], toName: this.names[x.to] || x.to_mac }));
      return { wireless: l.filter(x => x.type === 'wireless'), wired: l.filter(x => x.type === 'wired') };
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
  mounted() { this.load(); },
  methods: {
    fmtRate, tune,
    reset() { this.form = JSON.parse(JSON.stringify(this.site.hive)); },
    async load() {
      if (!state.siteId) return;
      this.site = await get(`/api/sites/${state.siteId}`);
      this.reset();
    },
    apply() { if (this.stranded.length) this.confirm = true; else this.save(); },
    async save() {
      this.confirm = false; this.saving = true;
      try {
        await put(`/api/sites/${state.siteId}`, { hive: this.form });
        toast('ok', 'Gespeichert', 'Wird auf alle APs übertragen.');
        await this.load(); this.$emit('saved');
      } catch (e) { toastError(e); } finally { this.saving = false; }
    },
  },
  template: `
  <div v-if="form">
    <div class="grid split">
      <div class="card">
        <div class="card-head"><h3>Verbindung der APs</h3></div>
        <div class="col" style="padding:14px 20px 16px">
          <div class="choice" :class="{on: form.backhaul==='auto'}" @click="form.backhaul='auto'"><div class="c-ico"><icon name="mesh"/></div>
            <div><div class="c-title">LAN + Mesh <span class="badge blue">Empfohlen</span></div><div class="c-desc">APs ohne Kabel verbinden sich per Funk.</div></div></div>
          <div class="choice" :class="{on: form.backhaul==='lan'}" @click="form.backhaul='lan'"><div class="c-ico"><icon name="cable"/></div>
            <div><div class="c-title">Nur LAN</div><div class="c-desc">Jeder AP braucht ein Kabel.</div></div></div>
          <div class="choice" :class="{on: form.backhaul==='mesh'}" @click="form.backhaul='mesh'"><div class="c-ico"><icon name="radio"/></div>
            <div><div class="c-title">Mesh dediziert</div><div class="c-desc">5 GHz nur für die Funkstrecke, Clients auf 2,4 GHz.</div></div></div>
        </div>
        <div class="setting" v-if="form.backhaul !== 'lan'"><div class="s-text"><div class="s-title">Mesh auch über 2,4 GHz</div><div class="s-desc">Zusätzliche Strecke mit mehr Reichweite.</div></div>
          <div class="s-ctrl"><toggle v-model="form.mesh_24ghz"/></div></div>
        <div class="setting" v-if="form.backhaul === 'auto' || (form.backhaul === 'mesh' && form.mesh_24ghz)"><div class="s-text"><div class="s-title">Mesh-Failover</div><div class="s-desc">Bei Kabelausfall auf Funk wechseln.</div></div>
          <div class="s-ctrl"><toggle v-model="form.mesh_failover"/></div></div>
        <div class="setting" v-if="site.hive.backhaul !== 'lan'"><div class="s-text"><div class="s-title">Gemeinsame Kanäle</div><div class="s-desc">Misst ein bis drei Minuten lang. Alle APs müssen am LAN hängen.</div></div>
          <div class="s-ctrl"><button class="btn sm" :disabled="dirty" @click="tune">Abstimmen</button></div></div>
      </div>
      <div class="card">
        <div class="card-head"><h3>Hive</h3></div>
        <div class="col" style="padding:14px 20px 18px;gap:14px">
          <div class="field"><label>Name</label><input class="input" v-model="form.name"></div>
          <div class="field"><label>Passwort</label><password-input v-model="form.password" generate/></div>
        </div>
      </div>
    </div>
    <save-bar :show="!!dirty" :saving="saving" @save="apply" @reset="reset"/>
    <modal v-if="confirm" title="Verbindung geht verloren" @close="confirm = false">
      <div><b>{{ stranded.join(', ') }}</b> {{ stranded.length > 1 ? 'hängen' : 'hängt' }} nur an der Funkstrecke, die du abschaltest. Auch der Rollback hilft dann nicht. Schließe zuerst ein Kabel an.</div>
      <template #foot><button class="btn" @click="confirm = false">Abbrechen</button><button class="btn danger solid" @click="save">Trotzdem anwenden</button></template>
    </modal>

    <div class="card mt" v-if="links.wireless.length">
      <div class="card-head"><h3>Funkstrecken</h3><span class="live"><span class="dot green"></span>Live</span></div>
      <div class="table-wrap" style="padding:6px">
        <table class="tbl"><thead><tr><th>Von</th><th>Zu</th><th>Signal</th><th class="num m-hide">SNR</th><th class="num m-hide">Tx / Rx</th><th>Kanal</th><th class="m-hide">Status</th><th class="m-hide">Verbunden</th></tr></thead>
          <tbody><tr v-for="l in links.wireless">
            <td class="bold">{{ l.fromName }}</td><td>{{ l.toName }}</td>
            <td><signal :rssi="l.rssi" show-label/></td>
            <td class="num m-hide">{{ l.snr ?? '–' }} dB</td><td class="num small m-hide">{{ fmtRate(l.tx_rate) }} / {{ fmtRate(l.rx_rate) }}</td>
            <td>{{ l.channel ?? '–' }}<div class="tiny faint">{{ RADIO_BAND_LABEL[l.band] }}</div></td><td class="m-hide"><span class="badge">{{ l.state || '–' }}</span></td><td class="small m-hide">{{ l.conn_time || '–' }}</td></tr></tbody></table>
      </div>
    </div>
    <div class="card mt" v-if="links.wired.length">
      <div class="card-head"><h3>Nachbarn im LAN</h3></div>
      <div class="table-wrap" style="padding:6px">
        <table class="tbl"><thead><tr><th>Access Point</th><th>Nachbar</th><th class="m-hide">Port</th><th class="m-hide">IP</th></tr></thead>
          <tbody><tr v-for="l in links.wired"><td class="bold">{{ l.fromName }}</td><td>{{ l.toName }}</td><td class="mono m-hide">{{ l.ifname }}</td><td class="mono m-hide">{{ l.ip || '–' }}</td></tr></tbody></table>
      </div>
    </div>
  </div>`,
};

// ------------------------------------------------------------------ view
const TABS = [{ value: 'topology', label: 'Topologie' }, { value: 'clients', label: 'Clients' }, { value: 'mesh', label: 'Mesh & Hive' }];

export const NetworkView = {
  components: { Topology, ClientsTab, MeshTab },
  data() { return { topo: null, clients: [], detail: null, timer: null, TABS }; },
  computed: {
    tab() { return TABS.some(t => t.value === state.route.params.tab) ? state.route.params.tab : 'topology'; },
    // the open sheet follows the live values
    client() { return this.detail && (this.clients.find(c => c.mac === this.detail.mac) || this.detail); },
    facts() {
      const c = this.client;
      return [['IP', c.ip || '–'], ['MAC', c.mac], ['Access Point', c.ap_name], ['WLAN', c.ssid + (c.network_vlan ? ` · VLAN ${c.network_vlan}` : '')],
        ['Band', `${RADIO_BAND_LABEL[c.band] || '–'} · Kanal ${c.channel ?? '–'}`], ['Signal', `${c.rssi ?? '–'} dBm · ${signalQuality(c.rssi).label}`],
        ['SNR', `${c.snr ?? '–'} dB`], ['Tx / Rx', `${fmtRate(c.tx_rate)} / ${fmtRate(c.rx_rate)}`],
        ['Standard', [c.phymode, c.auth_mode].filter(Boolean).join(' · ') || '–'], ['Verbunden', c.assoc_time || '–']];
    },
  },
  watch: { 'state.siteId'() { this.topo = null; this.clients = []; this.load(); } },
  mounted() { this.load(); this.timer = setInterval(this.load, 3000); },
  unmounted() { clearInterval(this.timer); },
  methods: {
    setTab(tab) { navigate('network', tab === 'topology' ? {} : { tab }); },
    async load() {
      const site = state.siteId;
      if (!site) return;
      try {
        const [t, c] = await Promise.all([get(`/api/topology?site_id=${site}`), get(`/api/clients?site_id=${site}`)]);
        if (site === state.siteId) { this.topo = t; this.clients = c.clients; }
      } catch (e) { /* ignore */ }
    },
    async kick(c) {
      try { await post(`/api/devices/${c.ap_id}/kick`, { mac: c.mac }); toast('ok', 'Client getrennt'); this.detail = null; } catch (e) { toastError(e); }
    },
  },
  template: `
  <div>
    <seg class="mb tabs" :model-value="tab" @update:model-value="setTab" :options="TABS"/>
    <template v-if="topo">
      <template v-if="tab === 'topology'">
        <div v-if="topo.nodes.length" class="card card-pad"><topology :topo="topo" :clients="clients" @client="detail = $event"/></div>
        <div v-else class="card"><empty icon="mesh" title="Noch keine Access Points"><button class="btn primary" @click="navigate('devices')">Geräte suchen</button></empty></div>
      </template>
      <clients-tab v-else-if="tab === 'clients'" :clients="clients" @client="detail = $event"/>
      <mesh-tab v-else :topo="topo" @saved="load"/>
    </template>
    <modal v-if="client" :title="client.ip || client.mac" @close="detail = null">
      <div class="kv"><template v-for="[k, v] in facts"><span class="k">{{ k }}</span><span class="v">{{ v }}</span></template></div>
      <template #foot><button class="btn danger" @click="kick(client)">Trennen</button><div class="spacer"></div><button class="btn" @click="detail = null">Schließen</button></template>
    </modal>
  </div>`,
};
