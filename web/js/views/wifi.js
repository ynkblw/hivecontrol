import { state, get, post, put, del, toast, toastError, genPassword, SECURITY_LABEL, BANDS_LABEL } from '../core.js';

const EU24 = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13];

export const WifiView = {
  data() { return { site: null, clients: [], edit: null, radio: null, savingRadio: false, qr: null, confirmDel: null, timer: null, chan: null }; },
  computed: {
    countBySsid() { const m = {}; this.clients.forEach(c => { m[c.ssid] = (m[c.ssid] || 0) + 1; }); return m; },
    chan24() { return this.devChannels('wifi0', EU24); },
    chan5() { return this.devChannels('wifi1', [36, 40, 44, 48, 149, 153, 157, 161, 165]); },
    radioDirty() { return this.site && JSON.stringify(this.radio) !== JSON.stringify(this.site.radio); },
  },
  watch: { 'state.siteId'() { this.load(); } },
  mounted() { this.load(); this.timer = setInterval(this.loadClients, 5000); },
  unmounted() { clearInterval(this.timer); },
  methods: {
    async load() {
      if (!state.siteId) return;
      this.site = await get(`/api/sites/${state.siteId}`);
      this.radio = JSON.parse(JSON.stringify(this.site.radio));
      this.loadClients();
    },
    async loadClients() { try { this.clients = (await get(`/api/clients?site_id=${state.siteId}`)).clients; } catch (e) { /* ignore */ } },
    devChannels(r, fallback) {
      // channel list reported by an online AP (respects its country code)
      const c = this.chan && this.chan[r];
      return c && c.length ? c : fallback;
    },
    newNet() {
      this.edit = { id: null, ssid: '', security: 'wpa2', passphrase: genPassword(12), vlanOn: false, vlan: null, bands: 'both',
        hidden: false, client_isolation: false, maxOn: false, max_clients: 100, enabled: true, err: '', busy: false, show: false };
    },
    editNet(w) {
      this.edit = { ...w, vlanOn: !!w.vlan, maxOn: !!w.max_clients, max_clients: w.max_clients || 100, err: '', busy: false };
    },
    async saveNet() {
      const e = this.edit; e.err = ''; e.busy = true;
      const body = {
        ssid: e.ssid.trim(), security: e.security, passphrase: e.security === 'open' ? null : e.passphrase,
        vlan: e.vlanOn ? Number(e.vlan) || null : null, bands: e.bands, hidden: e.hidden, client_isolation: e.client_isolation,
        max_clients: e.maxOn ? Number(e.max_clients) || null : null, enabled: e.enabled,
      };
      try {
        if (e.id) await put(`/api/sites/${state.siteId}/wifi/${e.id}`, body);
        else await post(`/api/sites/${state.siteId}/wifi`, body);
        toast('ok', e.id ? 'WLAN gespeichert' : 'WLAN angelegt', 'Wird auf die Access Points übertragen …');
        this.edit = null; this.load();
      } catch (err) { e.err = err.message; } finally { e.busy = false; }
    },
    async toggle(w) {
      try { await put(`/api/sites/${state.siteId}/wifi/${w.id}`, { enabled: !w.enabled }); this.load(); } catch (e) { toastError(e); }
    },
    async remove(w) {
      try { await del(`/api/sites/${state.siteId}/wifi/${w.id}`); toast('ok', 'WLAN gelöscht', w.ssid); this.confirmDel = null; this.edit = null; this.load(); } catch (e) { toastError(e); }
    },
    async saveRadio() {
      this.savingRadio = true;
      try { await put(`/api/sites/${state.siteId}`, { radio: this.radio }); toast('ok', 'Funkeinstellungen gespeichert', 'Wird auf alle Access Points übertragen …'); this.load(); }
      catch (e) { toastError(e); } finally { this.savingRadio = false; }
    },
    qrText(w) {
      const esc = s => (s || '').replace(/([\\;,:"])/g, '\\$1');
      const t = w.security === 'open' ? 'nopass' : (w.security === 'wpa3' ? 'SAE' : 'WPA');
      return `WIFI:T:${t};S:${esc(w.ssid)};${w.security === 'open' ? '' : 'P:' + esc(w.passphrase) + ';'}${w.hidden ? 'H:true;' : ''};`;
    },
  },
  async created() {
    // channel lists from the first online AP (country specific)
    try {
      const d = state.devices.find(x => x.state === 'online');
      if (d) { const full = await get(`/api/devices/${d.id}`); this.chan = { wifi0: (full.channels.wifi0 || []).map(c => c.channel), wifi1: (full.channels.wifi1 || []).map(c => c.channel) }; }
    } catch (e) { /* ignore */ }
  },
  template: `
  <div v-if="site">
    <div class="grid grid-3">
      <div v-for="w in site.wifi" :key="w.id" class="card wifi-card" @click="editNet(w)">
        <div class="row"><div class="w-ico" :class="{off: !w.enabled}"><icon name="wifi"/></div>
          <div style="flex:1;min-width:0"><div class="w-name ellipsis">{{ w.ssid }}</div>
            <div class="small muted">{{ w.enabled ? (countBySsid[w.ssid] || 0) + ' Clients verbunden' : 'Deaktiviert' }}</div></div>
          <toggle :model-value="w.enabled" @update:model-value="toggle(w)"/></div>
        <div class="chip-list">
          <span class="badge" :class="w.security === 'open' ? 'orange' : 'green'"><icon :name="w.security === 'open' ? 'unlock' : 'lock'" size="12"/>{{ SECURITY_LABEL[w.security] }}</span>
          <span class="badge">{{ BANDS_LABEL[w.bands] }}</span>
          <span class="badge blue" v-if="w.vlan">VLAN {{ w.vlan }}</span>
          <span class="badge" v-if="w.hidden">Versteckt</span>
          <span class="badge purple" v-if="w.client_isolation">Client-Isolation</span>
        </div>
        <div class="row"><div class="spacer"></div><button class="btn ghost sm" @click.stop="qr = w"><icon name="qr"/>QR-Code</button></div>
      </div>
      <div class="card wifi-card add" @click="newNet"><icon name="plus" size="26"/><div class="bold">Neues WLAN</div></div>
    </div>

    <div class="card mt-l" v-if="radio">
      <div class="card-head"><icon name="radio" size="18" style="color:var(--accent)"/><h3>Funk-Einstellungen</h3><span class="card-sub">gelten für alle Access Points dieses Systems</span></div>
      <div class="setting"><div class="s-text"><div class="s-title">2,4 GHz – Kanal</div><div class="s-desc">Automatisch wählt jeder AP den besten freien Kanal (ACSP). Empfohlen: 1, 6 oder 11.</div></div>
        <div class="s-ctrl"><select class="input" v-model="radio.band24.channel" style="width:160px"><option value="auto">Automatisch</option><option v-for="c in chan24" :value="c">Kanal {{ c }}</option></select></div></div>
      <div class="setting"><div class="s-text"><div class="s-title">2,4 GHz – Sendeleistung</div></div>
        <div class="s-ctrl"><select class="input" v-model="radio.band24.power" style="width:160px"><option value="auto">Automatisch</option><option v-for="p in 20" :value="p">{{ p }} dBm</option></select></div></div>
      <div class="setting"><div class="s-text"><div class="s-title">5 GHz – Kanal</div><div class="s-desc">Die Kanalliste richtet sich nach dem Ländercode der Access Points.</div></div>
        <div class="s-ctrl"><select class="input" v-model="radio.band5.channel" style="width:160px"><option value="auto">Automatisch</option><option v-for="c in chan5" :value="c">Kanal {{ c }}</option></select></div></div>
      <div class="setting"><div class="s-text"><div class="s-title">5 GHz – Kanalbreite</div><div class="s-desc">80 MHz = höchster Durchsatz, 20/40 MHz = robuster bei vielen APs.</div></div>
        <div class="s-ctrl"><seg v-model="radio.band5.width" :options="[{value:20,label:'20'},{value:40,label:'40'},{value:80,label:'80 MHz'}]"/></div></div>
      <div class="setting"><div class="s-text"><div class="s-title">5 GHz – Sendeleistung</div></div>
        <div class="s-ctrl"><select class="input" v-model="radio.band5.power" style="width:160px"><option value="auto">Automatisch</option><option v-for="p in 20" :value="p">{{ p }} dBm</option></select></div></div>
      <div class="setting"><div class="s-text"><div class="s-title">Band Steering</div><div class="s-desc">Dualband-fähige Geräte bevorzugt ins 5-GHz-Band lenken.</div></div>
        <div class="s-ctrl"><toggle v-model="radio.band_steering"/></div></div>
      <div class="setting" v-if="radioDirty"><div class="spacer"></div><button class="btn" @click="radio = JSON.parse(JSON.stringify(site.radio))">Verwerfen</button>
        <button class="btn primary" :disabled="savingRadio" @click="saveRadio"><span v-if="savingRadio" class="spinner sm white"></span>Speichern & anwenden</button></div>
    </div>

    <modal v-if="edit" :title="edit.id ? 'WLAN bearbeiten' : 'Neues WLAN'" @close="edit = null">
      <div class="col" style="gap:14px">
        <div class="field"><label>Name (SSID)</label><input class="input" v-model="edit.ssid" maxlength="32" placeholder="z. B. Büro" autofocus></div>
        <div class="field"><label>Sicherheit</label>
          <seg v-model="edit.security" block :options="[{value:'wpa2',label:'WPA2'},{value:'wpa2wpa3',label:'WPA2/WPA3'},{value:'wpa3',label:'WPA3'},{value:'open',label:'Offen'}]"/>
          <div class="hint">{{ {wpa2:'Kompatibel mit praktisch allen Geräten.', wpa2wpa3:'WPA3 für neue Geräte, WPA2 für ältere (Übergangsmodus).', wpa3:'Höchste Sicherheit – ältere Geräte können sich ggf. nicht verbinden.', open:'Ohne Passwort – nur für Gastnetze mit Isolation empfohlen.'}[edit.security] }}</div></div>
        <div class="field" v-if="edit.security !== 'open'"><label>Passwort</label><password-input v-model="edit.passphrase" generate placeholder="8–63 Zeichen"/></div>
        <div class="field"><label>Frequenzbänder</label><seg v-model="edit.bands" block :options="[{value:'both',label:'2,4 + 5 GHz'},{value:'2.4',label:'Nur 2,4 GHz'},{value:'5',label:'Nur 5 GHz'}]"/></div>
        <div class="card" style="box-shadow:none">
          <div class="setting"><div class="s-text"><div class="s-title">VLAN</div><div class="s-desc">Datenverkehr dieses WLANs in ein eigenes VLAN taggen.</div></div>
            <div class="s-ctrl"><input v-if="edit.vlanOn" class="input" type="number" min="1" max="4094" v-model.number="edit.vlan" style="width:90px" placeholder="ID"><toggle v-model="edit.vlanOn"/></div></div>
          <div class="setting"><div class="s-text"><div class="s-title">Client-Isolation</div><div class="s-desc">Clients können sich untereinander nicht erreichen (Gastnetz).</div></div>
            <div class="s-ctrl"><toggle v-model="edit.client_isolation"/></div></div>
          <div class="setting"><div class="s-text"><div class="s-title">SSID verstecken</div></div><div class="s-ctrl"><toggle v-model="edit.hidden"/></div></div>
          <div class="setting"><div class="s-text"><div class="s-title">Client-Limit pro AP</div></div>
            <div class="s-ctrl"><input v-if="edit.maxOn" class="input" type="number" min="1" max="255" v-model.number="edit.max_clients" style="width:90px"><toggle v-model="edit.maxOn"/></div></div>
          <div class="setting"><div class="s-text"><div class="s-title">Aktiv</div></div><div class="s-ctrl"><toggle v-model="edit.enabled"/></div></div>
        </div>
        <div v-if="edit.err" class="err-text">{{ edit.err }}</div>
      </div>
      <template #foot>
        <button v-if="edit.id" class="btn danger" @click="confirmDel = edit">Löschen</button><div class="spacer"></div>
        <button class="btn" @click="edit = null">Abbrechen</button>
        <button class="btn primary" :disabled="edit.busy || !edit.ssid" @click="saveNet"><span v-if="edit.busy" class="spinner sm white"></span>{{ edit.id ? 'Speichern' : 'Anlegen' }}</button></template>
    </modal>

    <modal v-if="confirmDel" title="WLAN löschen?" @close="confirmDel = null">
      <div>„{{ confirmDel.ssid }}“ wird von allen Access Points entfernt. Verbundene Clients werden getrennt.</div>
      <template #foot><button class="btn" @click="confirmDel = null">Abbrechen</button><button class="btn danger solid" @click="remove(confirmDel)">Löschen</button></template>
    </modal>

    <modal v-if="qr" :title="qr.ssid" @close="qr = null">
      <div class="col" style="align-items:center;gap:12px">
        <qr-code :text="qrText(qr)" :size="220"/>
        <div class="small muted center">Mit der Kamera scannen, um dich mit „{{ qr.ssid }}“ zu verbinden.</div>
        <div v-if="qr.passphrase" style="width:100%"><password-input :model-value="qr.passphrase" readonly/></div>
      </div>
    </modal>
  </div>`,
};
