import { state, get, post, put, del, toast, toastError, watchJob, refreshSites, refreshDevices, refreshDiscovery, setSite, download } from '../core.js';

export const SystemsView = {
  data() {
    return {
      site: null, form: null, saving: false,
      create: null, imp: null, impResult: null, exp: null, confirmDel: null,
    };
  },
  computed: {
    dirty() { return this.site && this.form && JSON.stringify(this.form) !== JSON.stringify(this.pick(this.site)); },
  },
  watch: { 'state.siteId'() { this.load(); } },
  mounted() { this.load(); },
  methods: {
    pick(s) {
      return { name: s.name, description: s.description, device_password: s.device_password, disable_cloud: s.disable_cloud,
        extra_cli: (s.extra_cli || []).join('\n'), eth1: JSON.parse(JSON.stringify(s.defaults.eth1)), led: s.defaults.led.mode };
    },
    async load() {
      await refreshSites();
      if (!state.siteId) return;
      this.site = await get(`/api/sites/${state.siteId}`);
      this.form = this.pick(this.site);
    },
    async save() {
      this.saving = true;
      const f = this.form;
      try {
        await put(`/api/sites/${state.siteId}`, {
          name: f.name, description: f.description, device_password: f.device_password, disable_cloud: f.disable_cloud,
          extra_cli: f.extra_cli.split('\n').map(x => x.trim()).filter(Boolean),
          defaults: { eth1: { ...f.eth1, vlan: f.eth1.vlan || null }, led: { mode: f.led } },
        });
        toast('ok', 'System gespeichert', 'Änderungen werden auf alle Access Points übertragen.');
        this.load();
      } catch (e) { toastError(e); } finally { this.saving = false; }
    },
    async doCreate() {
      try {
        const s = await post('/api/sites', { name: this.create.name, description: this.create.description });
        this.create = null; await refreshSites(); setSite(s.id); this.load(); toast('ok', 'System angelegt', s.name);
      } catch (e) { this.create.err = e.message; }
    },
    async doExport(s, secrets) {
      try {
        const res = await fetch(`/api/sites/${s.id}/export?secrets=${secrets}`, { credentials: 'same-origin' });
        if (!res.ok) throw new Error((await res.json()).detail);
        const text = await res.text();
        download(`${s.name.replace(/[^A-Za-z0-9_-]+/g, '-')}.yaml`, text);
        this.exp = null;
      } catch (e) { toastError(e, 'Export fehlgeschlagen'); }
    },
    readFile(ev) {
      const f = ev.target.files[0]; if (!f) return;
      const r = new FileReader();
      r.onload = () => { this.imp.yaml = r.result; if (!this.imp.name) this.imp.name = ''; };
      r.readAsText(f);
    },
    async doImport() {
      this.imp.busy = true; this.imp.err = '';
      try {
        const r = await post('/api/sites/import', { yaml: this.imp.yaml, name: this.imp.name || null });
        this.imp = null;
        await refreshSites(); setSite(r.site.id); await refreshDiscovery();
        const assign = {};
        r.devices.forEach(d => { const s = r.suggestions[d.id]; assign[d.id] = s ? (s.type === 'device' ? s.device_id : 'ip:' + s.ip) : ''; });
        const allDevs = (await this.loadAllDevices()).filter(x => x.mac && x.site_id !== r.site.id);
        this.impResult = { ...r, assign, allDevs, busy: false };
        this.load();
      } catch (e) { this.imp.err = e.message; } finally { if (this.imp) this.imp.busy = false; }
    },
    async applyAssign() {
      const r = this.impResult; r.busy = true;
      try {
        for (const d of r.devices) {
          const v = r.assign[d.id]; if (!v) continue;
          const body = v.startsWith('ip:') ? { ip: v.slice(3) } : { source_device_id: v };
          const res = await post(`/api/devices/${d.id}/assign`, body);
          watchJob(res.job);
        }
        this.impResult = null; refreshDevices(); this.load();
      } catch (e) { toastError(e, 'Zuordnung fehlgeschlagen'); } finally { if (this.impResult) this.impResult.busy = false; }
    },
    async loadAllDevices() { try { return (await get('/api/devices')).devices; } catch (e) { return []; } },
    async doDelete(s) {
      try { await del(`/api/sites/${s.id}?force=true`); this.confirmDel = null; await refreshSites(); setSite(state.sites[0].id); this.load(); toast('ok', 'System gelöscht'); }
      catch (e) { toastError(e); }
    },
    open(s) { setSite(s.id); this.load(); },
    async applyAll() { try { watchJob(await post(`/api/sites/${state.siteId}/apply`)); } catch (e) { toastError(e); } },
  },
  template: `
  <div>
    <div class="row mb"><div class="bold" style="font-size:15px">Alle Systeme</div><div class="spacer"></div>
      <button class="btn" @click="imp = {yaml: '', name: '', busy: false, err: ''}"><icon name="upload"/>YAML importieren</button>
      <button class="btn primary" @click="create = {name: '', description: '', err: ''}"><icon name="plus"/>Neues System</button></div>
    <div class="grid grid-3">
      <div v-for="s in state.sites" :key="s.id" class="card card-pad" :style="{outline: s.id === state.siteId ? '2px solid var(--accent)' : 'none'}">
        <div class="row"><div class="site-ico" style="width:38px;height:38px;border-radius:10px;background:var(--accent-soft);color:var(--accent);display:grid;place-items:center;font-weight:700">{{ s.name.slice(0,1).toUpperCase() }}</div>
          <div style="flex:1;min-width:0"><div class="bold ellipsis">{{ s.name }}</div><div class="small muted ellipsis">{{ s.description || 'Hive ' + s.hive }}</div></div>
          <span v-if="s.id === state.siteId" class="badge blue">Aktiv</span></div>
        <div class="row mt small muted" style="gap:16px"><span><b>{{ s.online }}</b>/{{ s.devices }} APs online</span><span><b>{{ s.clients }}</b> Clients</span><span><b>{{ s.wifi }}</b> WLANs</span></div>
        <div class="row mt">
          <button class="btn sm" v-if="s.id !== state.siteId" @click="open(s)">Öffnen</button>
          <button class="btn sm" @click="exp = s"><icon name="download"/>Export</button><div class="spacer"></div>
          <button class="btn sm ghost danger" v-if="state.sites.length > 1" @click="confirmDel = s"><icon name="trash"/></button></div>
      </div>
    </div>

    <div class="card mt-l" v-if="form">
      <div class="card-head"><h3>Einstellungen von „{{ site.name }}“</h3><div class="spacer"></div>
        <button class="btn sm" @click="applyAll"><icon name="refresh"/>Alle APs neu provisionieren</button></div>
      <div class="setting"><div class="s-text"><div class="s-title">Name</div></div><div class="s-ctrl"><input class="input" v-model="form.name"></div></div>
      <div class="setting"><div class="s-text"><div class="s-title">Beschreibung</div></div><div class="s-ctrl"><input class="input" v-model="form.description" placeholder="optional"></div></div>
      <div class="setting"><div class="s-text"><div class="s-title">Admin-/SSH-Passwort der Access Points</div><div class="s-desc">Benutzer „{{ site.device_username }}“. Änderungen werden per SSH auf alle APs übertragen und verifiziert.</div></div>
        <div class="s-ctrl" style="width:300px"><password-input v-model="form.device_password" generate/></div></div>
      <div class="setting"><div class="s-text"><div class="s-title">Status-LEDs (Standard)</div><div class="s-desc">Eco: LEDs blinken nach 24 h nur noch kurz.</div></div>
        <div class="s-ctrl"><seg v-model="form.led" :options="[{value:'on',label:'Ein'},{value:'eco',label:'Eco'},{value:'off',label:'Aus'}]"/></div></div>
      <div class="setting"><div class="s-text"><div class="s-title">ETH1-Port (Standard)</div><div class="s-desc">Pro Gerät unter Geräte → Ports überschreibbar.</div></div>
        <div class="s-ctrl"><seg v-model="form.eth1.mode" :options="[{value:'uplink',label:'Uplink'},{value:'access',label:'Access'},{value:'trunk',label:'Trunk'},{value:'disabled',label:'Aus'}]"/></div></div>
      <div class="setting" v-if="form.eth1.mode === 'access' || form.eth1.mode === 'trunk'"><div class="s-text"><div class="s-title">{{ form.eth1.mode === 'access' ? 'Access-VLAN' : 'Natives VLAN / erlaubte VLANs' }}</div></div>
        <div class="s-ctrl"><input class="input" type="number" style="width:100px" v-model.number="form.eth1.vlan" placeholder="nativ">
          <input v-if="form.eth1.mode === 'trunk'" class="input mono" style="width:150px" v-model="form.eth1.allowed_vlans" placeholder="all"></div></div>
      <div class="setting"><div class="s-text"><div class="s-title">Cloud-Verbindung deaktivieren</div><div class="s-desc">Verhindert, dass die APs versuchen, sich mit ExtremeCloud IQ (CAPWAP) zu verbinden.</div></div>
        <div class="s-ctrl"><toggle v-model="form.disable_cloud"/></div></div>
      <div class="setting" style="display:block"><div class="s-title">Zusätzliche CLI-Befehle für alle APs</div><div class="s-desc mb">Ein Befehl pro Zeile, z. B. <span class="mono">ntp server 192.168.1.1</span> oder <span class="mono">clock time-zone 1</span>.</div>
        <textarea class="input" v-model="form.extra_cli"></textarea></div>
      <div class="setting" v-if="dirty"><div class="spacer"></div><button class="btn" @click="form = pick(site)">Verwerfen</button>
        <button class="btn primary" :disabled="saving" @click="save"><span v-if="saving" class="spinner sm white"></span>Speichern & anwenden</button></div>
    </div>

    <modal v-if="create" title="Neues System" @close="create = null">
      <div class="small muted mb">Ein System bündelt Access Points mit gemeinsamen WLANs, Hive und Einstellungen – z. B. ein Standort.</div>
      <div class="col" style="gap:14px"><div class="field"><label>Name</label><input class="input" v-model="create.name" placeholder="z. B. Lager" autofocus></div>
        <div class="field"><label>Beschreibung</label><input class="input" v-model="create.description" placeholder="optional"></div>
        <div v-if="create.err" class="err-text">{{ create.err }}</div></div>
      <template #foot><button class="btn" @click="create = null">Abbrechen</button><button class="btn primary" :disabled="!create.name" @click="doCreate">Anlegen</button></template>
    </modal>

    <modal v-if="exp" :title="'„' + exp.name + '“ exportieren'" @close="exp = null">
      <div class="small">Das System wird als YAML-Datei gespeichert: WLANs, Hive, Funk, Ports, LEDs und alle Geräteplätze mit ihren individuellen Einstellungen. Damit kannst du es später – auch auf anderer Hardware – wieder einspielen.</div>
      <div class="col mt" style="gap:10px">
        <div class="choice" @click="doExport(exp, true)"><div class="c-ico"><icon name="key"/></div><div><div class="c-title">Mit Passwörtern</div><div class="c-desc">Vollständige Sicherung inkl. WLAN-, Hive- und Geräte-Passwörtern. Sicher aufbewahren!</div></div></div>
        <div class="choice" @click="doExport(exp, false)"><div class="c-ico"><icon name="shield"/></div><div><div class="c-title">Ohne Passwörter</div><div class="c-desc">Als Vorlage zum Teilen. Beim Import werden neue Passwörter erzeugt.</div></div></div>
      </div>
    </modal>

    <modal v-if="imp" title="System aus YAML importieren" @close="imp = null" wide>
      <div class="col" style="gap:12px">
        <div class="row"><label class="btn"><icon name="upload"/>Datei wählen<input type="file" accept=".yaml,.yml,text/yaml" @change="readFile" style="display:none"></label>
          <span class="small muted">oder Inhalt einfügen</span></div>
        <textarea class="input" v-model="imp.yaml" style="min-height:220px" placeholder="format: hivecontrol/system ..."></textarea>
        <div class="field"><label>Name (optional, überschreibt den Namen aus der Datei)</label><input class="input" v-model="imp.name"></div>
        <div v-if="imp.err" class="err-text">{{ imp.err }}</div>
      </div>
      <template #foot><button class="btn" @click="imp = null">Abbrechen</button>
        <button class="btn primary" :disabled="!imp.yaml || imp.busy" @click="doImport"><span v-if="imp.busy" class="spinner sm white"></span>Importieren</button></template>
    </modal>

    <modal v-if="impResult" title="Import abgeschlossen – Hardware zuordnen" @close="impResult = null" wide>
      <div v-for="w in impResult.warnings" class="banner warn mb" style="padding:8px 12px"><div class="small">{{ w }}</div></div>
      <div class="small muted mb">System „{{ impResult.site.name }}“ wurde mit {{ impResult.devices.length }} Geräteplätzen angelegt. Ordne jetzt Access Points zu – oder später über Geräte → Hardware zuordnen.</div>
      <table class="tbl" v-if="impResult.devices.length"><thead><tr><th>Geräteplatz</th><th>Ursprüngliche Hardware</th><th>Zuordnen zu</th></tr></thead>
        <tbody><tr v-for="d in impResult.devices"><td class="bold">{{ d.name }}</td>
          <td class="mono small">{{ impResult.hints[d.id]?.mac || '–' }}</td>
          <td><select class="input" v-model="impResult.assign[d.id]"><option value="">Später</option>
            <optgroup label="Neu gefunden"><option v-for="f in state.discovered" :value="'ip:' + f.ip">{{ f.model }} · {{ f.ip }} · {{ f.mac }}</option></optgroup>
            <optgroup label="Bereits verwaltet (wird verschoben)"><option v-for="x in impResult.allDevs || []" :value="x.id">{{ x.name }} · {{ x.mac }}</option></optgroup>
          </select></td></tr></tbody></table>
      <template #foot><button class="btn" @click="impResult = null">Später</button>
        <button class="btn primary" :disabled="impResult.busy" @click="applyAssign"><span v-if="impResult.busy" class="spinner sm white"></span>Zuordnen & konfigurieren</button></template>
    </modal>

    <modal v-if="confirmDel" title="System löschen?" @close="confirmDel = null">
      <div>„{{ confirmDel.name }}“ inklusive aller WLANs und Geräteplätze wird gelöscht. Zugeordnete Access Points werden aus dem Controller entfernt (ihre Konfiguration bleibt auf dem Gerät).</div>
      <template #foot><button class="btn" @click="confirmDel = null">Abbrechen</button><button class="btn danger solid" @click="doDelete(confirmDel)">Löschen</button></template>
    </modal>
  </div>`,
};
