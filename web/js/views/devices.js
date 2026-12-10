import { state, get, post, toast, toastError, watchJob, refreshDevices, refreshDiscovery, fmtAgo, fmtUptime } from '../core.js';

export const DevicesView = {
  data() {
    return {
      q: '', scanning: false,
      adopt: null,       // {found, name, site_id, username, password, busy, err}
      manual: null,      // {ip, username, password, busy, err}
      slotModal: null,   // {name}
    };
  },
  computed: {
    devices() {
      const q = this.q.toLowerCase();
      return state.devices.filter(d => !q || [d.name, d.ip, d.mac, d.serial].some(x => (x || '').toLowerCase().includes(q)));
    },
    discovered() { return state.discovered; },
    scanRunning() { return this.scanning || state.scan.running; },
  },
  methods: {
    fmtAgo, fmtUptime,
    async scan() {
      this.scanning = true;
      try {
        await post('/api/discovery/scan');
        for (let i = 0; i < 40; i++) {
          await new Promise(r => setTimeout(r, 1000));
          await refreshDiscovery();
          if (!state.scan.running) break;
        }
        toast('ok', 'Suche abgeschlossen', `${state.discovered.length} neue(s) Gerät(e) · ${state.scan.found_hosts ?? 0} SSH-Hosts geprüft`);
      } catch (e) { toastError(e); } finally { this.scanning = false; }
    },
    startAdopt(f) {
      this.adopt = { found: f, name: '', site_id: state.siteId, username: f.default_login ? '' : 'admin', password: '', busy: false, err: '' };
    },
    async doAdopt() {
      const a = this.adopt; a.busy = true; a.err = '';
      try {
        const r = await post('/api/discovery/adopt', {
          ip: a.found.ip, site_id: a.site_id, name: a.name || null,
          username: a.username || null, password: a.password || null,
        });
        watchJob(r.job);
        this.adopt = null;
        await Promise.all([refreshDevices(), refreshDiscovery()]);
        state.drawerDevice = r.device.id;
      } catch (e) { a.err = e.message; } finally { a.busy = false; }
    },
    async doManual() {
      const m = this.manual; m.busy = true; m.err = '';
      try {
        const f = await post('/api/discovery/probe', { ip: m.ip.trim(), username: m.username, password: m.password });
        this.manual = null;
        await refreshDiscovery();
        this.adopt = { found: f, name: '', site_id: state.siteId, username: m.username, password: m.password, busy: false, err: '' };
      } catch (e) { m.err = e.message; } finally { m.busy = false; }
    },
    async createSlot() {
      try {
        const d = await post('/api/devices', { site_id: state.siteId, name: this.slotModal.name });
        this.slotModal = null; await refreshDevices(); state.drawerDevice = d.id;
      } catch (e) { toastError(e); }
    },
    open(d) { state.drawerDevice = d.id; },
    statusText(f) {
      return { factory: 'Werkseinstellungen', configured: 'Vorkonfiguriert', locked: 'Passwort unbekannt', error: 'Fehler' }[f.status] || f.status;
    },
    statusCls(f) { return { factory: 'green', configured: 'blue', locked: 'orange', error: 'red' }[f.status] || ''; },
    radio(d, r) { return d.radios?.[r] || {}; },
    configBadge(d) {
      if (!d.mac) return ['Keine Hardware', 'orange'];
      if (d.busy) return ['Wird angewendet', 'blue'];
      if (d.last_apply?.ok === false) return ['Fehler', 'red'];
      if (d.config_dirty) return ['Ausstehend', 'orange'];
      return ['Aktuell', 'green'];
    },
  },
  template: `
  <div>
    <div v-if="state.passive.networks_isolated" class="banner warn mb"><div class="b-ico"><icon name="alert"/></div>
      <div style="flex:1"><div class="bold">Dein Heimnetz ist für HiveControl nicht sichtbar</div>
        <div class="small muted">HiveControl läuft vermutlich in Docker Desktop (Windows/macOS) und sieht nur das interne Docker-Netz
          ({{ (state.passive.networks || []).join(', ') || '–' }}). Gib unter Einstellungen den IP-Bereich deiner Access Points an, z. B. 192.168.1.0/24.</div></div>
      <button class="btn" @click="navigate('settings')">Einstellungen</button></div>
    <div class="row mb wrap">
      <div class="input-group" style="width:300px"><input class="input" v-model="q" placeholder="Suchen (Name, IP, MAC, Seriennr.)" style="padding-left:34px">
        <icon name="search" size="16" style="position:absolute;left:11px;top:10px;color:var(--text-3)"/></div>
      <div class="spacer"></div>
      <span class="small muted" v-if="state.scan.last">Letzte Suche {{ fmtAgo(state.scan.last) }}</span>
      <button class="btn" @click="slotModal = {name: ''}"><icon name="plus"/>Platzhalter</button>
      <button class="btn" @click="manual = {ip: '', username: 'admin', password: 'aerohive', busy: false, err: ''}"><icon name="link"/>Per IP hinzufügen</button>
      <button class="btn primary" :disabled="scanRunning" @click="scan"><span v-if="scanRunning" class="spinner sm white"></span><icon v-else name="search"/>Geräte suchen</button>
    </div>

    <div v-if="discovered.length" class="card mb">
      <div class="card-head"><h3>Neu gefunden</h3><span class="badge blue">{{ discovered.length }}</span><div class="spacer"></div>
        <span class="card-sub">Aerohive-Geräte im Netzwerk, die noch nicht verwaltet werden</span></div>
      <div class="grid grid-3" style="padding:14px 20px 20px">
        <div v-for="f in discovered" :key="f.mac || f.ip" class="card" style="padding:16px;box-shadow:none;background:var(--bg-sunken)">
          <div class="row"><div class="ap-ico online"></div>
            <div style="flex:1;min-width:0"><div class="bold">{{ f.model || 'Aerohive AP' }} <span class="faint small">{{ f.hostname }}</span></div>
              <div class="small muted mono">{{ f.ip }} · {{ f.mac || '–' }}</div></div></div>
          <div class="row mt-s wrap" style="gap:6px"><span class="badge" :class="statusCls(f)">{{ statusText(f) }}</span>
            <span v-if="f.firmware" class="badge">HiveOS {{ f.firmware }}</span>
            <span v-if="f.passive" class="badge purple" title="Per AMRP-Broadcast erkannt">AMRP</span>
            <span v-if="f.supported === false" class="badge orange">nicht getestet</span></div>
          <div v-if="f.message" class="tiny muted mt-s">{{ f.message }}</div>
          <div class="row mt"><span class="tiny faint">Seriennr. {{ f.serial || '–' }}</span><div class="spacer"></div>
            <button class="btn primary sm" @click="startAdopt(f)">Übernehmen</button></div>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="table-wrap">
        <table class="tbl">
          <thead><tr><th>Name</th><th>Status</th><th>IP-Adresse</th><th>Uplink</th><th>2,4 GHz</th><th>5 GHz</th><th class="num">Clients</th><th>Firmware</th><th>Laufzeit</th><th>Konfiguration</th></tr></thead>
          <tbody>
            <tr v-for="d in devices" :key="d.id" class="click" :class="{sel: state.drawerDevice === d.id}" @click="open(d)">
              <td><div class="name-cell"><div class="ap-ico" :class="{online: d.state==='online' && d.led !== 'off', ledoff: d.state==='online' && d.led === 'off', offline: d.mac && d.state!=='online', warn: !d.mac}"></div>
                <div style="min-width:0"><div class="n ellipsis">{{ d.name }}</div><div class="s mono">{{ d.mac || 'keine Hardware zugeordnet' }}</div></div></div></td>
              <td><state-badge :state="d.state" :busy="d.busy"/></td>
              <td class="mono">{{ d.ip || '–' }}</td>
              <td><span v-if="d.mesh.is_portal" class="badge"><icon name="cable" size="12"/> LAN</span>
                  <span v-else-if="d.mesh.uplink_wireless" class="badge blue"><icon name="mesh" size="12"/> Mesh</span><span v-else class="faint">–</span></td>
              <td class="small"><template v-if="radio(d,'wifi0').channel">Kanal {{ radio(d,'wifi0').channel }}<div class="tiny faint">{{ radio(d,'wifi0').util_total ?? '–' }} % belegt</div></template><span v-else class="faint">aus</span></td>
              <td class="small"><template v-if="radio(d,'wifi1').channel">Kanal {{ radio(d,'wifi1').channel }} · {{ radio(d,'wifi1').width }} MHz<div class="tiny faint">{{ radio(d,'wifi1').util_total ?? '–' }} % belegt</div></template><span v-else class="faint">aus</span></td>
              <td class="num bold">{{ d.mac ? d.clients : '–' }}</td>
              <td class="small">{{ d.firmware ? 'HiveOS ' + d.firmware : '–' }}</td>
              <td class="small">{{ fmtUptime(d.uptime) }}</td>
              <td><span class="badge" :class="configBadge(d)[1]">{{ configBadge(d)[0] }}</span></td>
            </tr>
          </tbody>
        </table>
        <empty v-if="!devices.length" icon="ap" title="Keine Geräte in diesem System" text="Neue AP230 auf Werkseinstellungen werden automatisch erkannt. Du kannst die Suche auch manuell starten.">
          <button class="btn primary" @click="scan" :disabled="scanRunning">Jetzt suchen</button></empty>
      </div>
    </div>
    <div class="small muted mt-s" v-if="state.passive.available === false">⚠ {{ state.passive.error }}</div>
    <div class="small faint mt-s">Durchsuchte Netze: {{ (state.passive.networks || []).join(', ') || '–' }}</div>

    <modal v-if="adopt" title="Access Point übernehmen" @close="adopt = null">
      <div class="row mb"><div class="ap-ico online"></div><div><div class="bold">{{ adopt.found.model || 'Aerohive AP' }} · {{ adopt.found.ip }}</div>
        <div class="small muted mono">{{ adopt.found.mac }} · Seriennr. {{ adopt.found.serial || '–' }}</div></div></div>
      <div class="col" style="gap:14px">
        <div class="field"><label>Name</label><input class="input" v-model="adopt.name" :placeholder="'z. B. AP Flur (Standard: AP230-' + ((adopt.found.mac||'').replace(/:/g,'').slice(-6).toUpperCase()) + ')'"></div>
        <div class="field"><label>System</label><select class="input" v-model="adopt.site_id"><option v-for="s in state.sites" :value="s.id">{{ s.name }}</option></select></div>
        <template v-if="!adopt.found.default_login">
          <div class="banner warn" style="padding:10px 14px"><div class="small">Das Gerät akzeptiert die Standard-Zugangsdaten nicht. Bitte aktuelle Zugangsdaten angeben.</div></div>
          <div class="form-grid"><div class="field"><label>Benutzer</label><input class="input" v-model="adopt.username"></div>
            <div class="field"><label>Passwort</label><password-input v-model="adopt.password"/></div></div>
        </template>
        <div class="small muted">Beim Übernehmen setzt HiveControl das Admin-Passwort des Systems, tritt dem Hive bei und überträgt alle WLANs. Ein automatisches Rollback schützt vor Verbindungsverlust.</div>
        <div v-if="adopt.err" class="err-text">{{ adopt.err }}</div>
      </div>
      <template #foot><button class="btn" @click="adopt = null">Abbrechen</button>
        <button class="btn primary" :disabled="adopt.busy" @click="doAdopt"><span v-if="adopt.busy" class="spinner sm white"></span>Übernehmen</button></template>
    </modal>

    <modal v-if="manual" title="Gerät per IP-Adresse hinzufügen" @close="manual = null">
      <div class="col" style="gap:14px">
        <div class="field"><label>IP-Adresse</label><input class="input mono" v-model="manual.ip" placeholder="192.168.1.20" @keyup.enter="doManual"></div>
        <div class="form-grid"><div class="field"><label>Benutzer</label><input class="input" v-model="manual.username"></div>
          <div class="field"><label>Passwort</label><password-input v-model="manual.password"/></div></div>
        <div class="hint small muted">Nützlich für Geräte in anderen Subnetzen oder mit geändertem Passwort.</div>
        <div v-if="manual.err" class="err-text">{{ manual.err }}</div>
      </div>
      <template #foot><button class="btn" @click="manual = null">Abbrechen</button>
        <button class="btn primary" :disabled="manual.busy || !manual.ip" @click="doManual"><span v-if="manual.busy" class="spinner sm white"></span>Verbinden</button></template>
    </modal>

    <modal v-if="slotModal" title="Geräteplatz anlegen" @close="slotModal = null">
      <div class="small muted mb">Ein Platzhalter enthält die komplette Gerätekonfiguration (Name, Kanäle, Ports …) ohne Hardware. Später ordnest du einen Access Point zu – ideal für Planung oder Geräteaustausch.</div>
      <div class="field"><label>Name</label><input class="input" v-model="slotModal.name" placeholder="z. B. AP Lager" @keyup.enter="createSlot"></div>
      <template #foot><button class="btn" @click="slotModal = null">Abbrechen</button><button class="btn primary" :disabled="!slotModal.name" @click="createSlot">Anlegen</button></template>
    </modal>
  </div>`,
};
