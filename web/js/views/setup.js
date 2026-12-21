import { state, post, get, genPassword } from '../core.js';

function validNet(n) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\/(\d{1,2}))?$/.exec(n);
  if (!m || m.slice(1, 5).some(o => +o > 255)) return false;
  const prefix = m[5] === undefined ? 24 : +m[5];
  return prefix >= 20 && prefix <= 32;
}

const STEPS = ['Start', 'Konto', 'WLAN', 'Mesh', 'Fertig'];
const S = { WELCOME: 0, ACCOUNT: 1, NETWORK: 2, MESH: 3, DONE: 4 };

export const SetupView = {
  data() {
    return {
      step: S.WELCOME,
      busy: false,
      err: '',
      f: {
        username: 'admin', password: '', password2: '',
        site_name: 'Mein Netzwerk',
        ssid: '', wifi_security: 'wpa2', passphrase: '',
        hive_name: '', hive_password: genPassword(16), backhaul: 'auto',
        device_password: genPassword(14), disable_cloud: true,
      },
      found: 0,
      net: { auto: [], isolated: false, value: '' },
      STEPS, S,
    };
  },
  watch: {
    f: { deep: true, handler() { this.err = ''; } },
    'net.value'() { this.err = ''; },
  },
  async created() {
    try {
      const st = await get('/api/setup/status');
      this.net.auto = st.networks || [];
      this.net.isolated = !!st.networks_isolated;
    } catch (e) { /* not critical */ }
  },
  computed: {
    netList() { return this.net.value.split(/[,;\s]+/).map(x => x.trim()).filter(Boolean); },
    hiveDefault() {
      return (this.f.site_name || 'hive').normalize('NFKD').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32).toLowerCase() || 'hive-1';
    },
  },
  methods: {
    goto(i) { if (i < this.step && this.step !== S.DONE) { this.step = i; this.err = ''; } },
    next() {
      this.err = '';
      const f = this.f;
      if (this.step === S.ACCOUNT) {
        if (f.username.trim().length < 3) return (this.err = 'Benutzername: mindestens 3 Zeichen');
        if (f.password.length < 8) return (this.err = 'Passwort: mindestens 8 Zeichen');
        if (f.password !== f.password2) return (this.err = 'Die Passwörter stimmen nicht überein');
      }
      if (this.step === S.NETWORK) {
        if (!f.site_name.trim()) return (this.err = 'Name fehlt');
        if (f.ssid && f.wifi_security !== 'open' && f.passphrase.length < 8) return (this.err = 'WLAN-Passwort: mindestens 8 Zeichen');
        const bad = this.netList.find(n => !validNet(n));
        if (bad) return (this.err = `Ungültiger IP-Bereich: ${bad}`);
        if (!f.hive_name) f.hive_name = this.hiveDefault;
      }
      if (this.step === S.MESH) {
        if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/.test(f.hive_name)) return (this.err = 'Hive-Name: Buchstaben, Ziffern, - und _ (max. 32)');
        if (f.hive_name.toLowerCase() === 'hive0') return (this.err = "'hive0' ist reserviert");
        if (f.hive_password.length < 8) return (this.err = 'Hive-Passwort: mindestens 8 Zeichen');
        if (f.device_password.length < 8) return (this.err = 'AP-Passwort: mindestens 8 Zeichen');
        return this.finish();
      }
      this.step++;
    },
    async finish() {
      this.busy = true;
      const f = this.f;
      try {
        await post('/api/setup', {
          username: f.username.trim(), password: f.password, site_name: f.site_name.trim(),
          hive_name: f.hive_name, hive_password: f.hive_password, backhaul: f.backhaul,
          device_password: f.device_password, disable_cloud: f.disable_cloud,
          wifi: f.ssid ? { ssid: f.ssid, security: f.wifi_security, passphrase: f.wifi_security === 'open' ? null : f.passphrase } : null,
          scan_networks: this.netList,
        });
        // give a scan that was just started (new search range) a moment to find the APs
        for (let i = 0; i < 8; i++) {
          try {
            const d = await get('/api/discovery');
            this.found = d.devices.filter(x => x.status === 'factory').length;
            if (this.found || !this.netList.length || (i > 1 && !d.scan.running)) break;
          } catch (e) { break; }
          await new Promise(r => setTimeout(r, 1000));
        }
        this.step = S.DONE;
      } catch (e) {
        this.err = e.message;
      } finally { this.busy = false; }
    },
    done() {
      location.hash = this.found ? '#/devices' : '#/dashboard';
      state.user = this.f.username.trim();
      state.needsSetup = false;
      state.authed = true;      // root watcher loads sites/devices and starts polling
    },
  },
  template: `
  <div class="setup-bg">
    <div class="card setup-card">
      <div v-if="step !== S.WELCOME" class="timeline">
        <div v-for="(label, i) in STEPS" :key="i" class="tl-step" :class="{done: i < step || step === S.DONE, cur: i === step && step !== S.DONE, click: i < step && step !== S.DONE}" @click="goto(i)">
          <div class="tl-dot"><icon v-if="i < step || step === S.DONE" name="check" size="13"/><span v-else>{{ i + 1 }}</span></div>
          <div class="tl-label">{{ label }}</div>
        </div>
      </div>

      <template v-if="step === S.WELCOME">
        <div class="lockup"><img src="/static/img/logo-mark.svg" alt="" class="lockup-mark"><div class="lockup-name">HiveControl</div><span class="wordmark lockup-by" role="img" aria-label="sheesh"></span></div>
        <p class="lead center mt">In zwei Minuten startklar.</p>
        <div class="safe-note"><icon name="shield" size="18"/><div>Deine Access Points bleiben unverändert, bis du sie übernimmst.</div></div>
        <button class="btn primary lg" style="width:100%" @click="step = S.ACCOUNT">Los geht’s</button>
      </template>

      <template v-if="step === S.ACCOUNT">
        <h1>Dein Konto</h1>
        <p class="lead">Für die Anmeldung bei HiveControl.</p>
        <div class="col" style="gap:14px">
          <div class="field"><label>Benutzername</label><input class="input" v-model="f.username" autocomplete="username" autocapitalize="off"></div>
          <div class="field"><label>Passwort</label><input class="input" type="password" v-model="f.password" autocomplete="new-password" placeholder="Mindestens 8 Zeichen"></div>
          <div class="field"><label>Passwort wiederholen</label><input class="input" type="password" v-model="f.password2" autocomplete="new-password" @keyup.enter="next"></div>
        </div>
      </template>

      <template v-if="step === S.NETWORK">
        <h1>Dein WLAN</h1>
        <p class="lead">Alle Access Points am Standort strahlen es aus.</p>
        <div class="col" style="gap:14px">
          <div class="field"><label>Standort</label><input class="input" v-model="f.site_name" placeholder="z. B. Zuhause"></div>
          <div class="field"><label>WLAN-Name</label><input class="input" v-model="f.ssid" placeholder="Leer lassen, um es später anzulegen" maxlength="32"></div>
          <template v-if="f.ssid">
            <div class="field"><label>Sicherheit</label>
              <seg v-model="f.wifi_security" block :options="[{value:'wpa2',label:'WPA2'},{value:'wpa2wpa3',label:'WPA2/3'},{value:'wpa3',label:'WPA3'},{value:'open',label:'Offen'}]"/></div>
            <div class="field" v-if="f.wifi_security !== 'open'"><label>WLAN-Passwort</label><password-input v-model="f.passphrase" generate placeholder="Mindestens 8 Zeichen"/></div>
          </template>
          <div v-if="net.isolated" class="field"><label>IP-Bereich der Access Points</label><input class="input mono" v-model="net.value" placeholder="192.168.1.0/24">
            <div class="hint">Docker Desktop kann ihn nicht selbst erkennen.</div></div>
        </div>
      </template>

      <template v-if="step === S.MESH">
        <h1>Verbindung der APs</h1>
        <p class="lead">Wie sind deine Access Points angeschlossen?</p>
        <div class="col">
          <div class="choice" :class="{on: f.backhaul==='auto'}" @click="f.backhaul='auto'"><div class="c-ico"><icon name="mesh"/></div>
            <div><div class="c-title">LAN + Mesh <span class="badge blue">Empfohlen</span></div><div class="c-desc">APs ohne Kabel verbinden sich per Funk.</div></div></div>
          <div class="choice" :class="{on: f.backhaul==='lan'}" @click="f.backhaul='lan'"><div class="c-ico"><icon name="cable"/></div>
            <div><div class="c-title">Nur LAN</div><div class="c-desc">Jeder AP hat ein Kabel.</div></div></div>
          <div class="choice" :class="{on: f.backhaul==='mesh'}" @click="f.backhaul='mesh'"><div class="c-ico"><icon name="radio"/></div>
            <div><div class="c-title">Mesh dediziert</div><div class="c-desc">5 GHz nur für die Funkstrecke, Clients auf 2,4 GHz.</div></div></div>
        </div>
        <details class="mt"><summary>Erweitert</summary>
          <div class="col" style="gap:14px;padding-top:12px">
            <div class="form-grid"><div class="field"><label>Hive-Name</label><input class="input" v-model="f.hive_name"></div>
              <div class="field"><label>Hive-Passwort</label><password-input v-model="f.hive_password" generate/></div></div>
            <div class="field"><label>Admin-Passwort der APs</label><password-input v-model="f.device_password" generate/></div>
            <label class="checkbox"><input type="checkbox" v-model="f.disable_cloud"><span>Cloud-Verbindung der APs abschalten</span></label>
          </div></details>
      </template>

      <template v-if="step === S.DONE">
        <div class="hero-ico ok"><icon name="check"/></div>
        <h1>Fertig</h1>
        <p class="lead">{{ found ? found + (found === 1 ? ' Access Point' : ' Access Points') + ' gefunden. Jetzt noch übernehmen.' : 'Schließe jetzt alle Access Points per LAN an. Sie erscheinen unter „Geräte“.' }}</p>
        <button class="btn primary lg" style="width:100%" @click="done">{{ found ? 'Zu den Geräten' : 'Zur Übersicht' }}</button>
      </template>

      <div v-if="err" class="err-text mt">{{ err }}</div>
      <div class="row mt-l" v-if="step > S.WELCOME && step < S.DONE">
        <button class="btn ghost lg" @click="step--; err=''">Zurück</button><div class="spacer"></div>
        <button class="btn primary lg" :disabled="busy" @click="next"><span v-if="busy" class="spinner sm white"></span>{{ step === S.MESH ? 'Abschließen' : 'Weiter' }}</button>
      </div>
    </div>
  </div>`,
};

export const LoginView = {
  data() { return { u: '', p: '', err: '', busy: false }; },
  methods: {
    async login() {
      this.busy = true; this.err = '';
      try {
        await post('/api/auth/login', { username: this.u, password: this.p });
        const me = await get('/api/auth/me');
        state.user = me.username; state.authed = true;
      } catch (e) { this.err = e.message; } finally { this.busy = false; }
    },
  },
  template: `
  <div class="setup-bg">
    <div class="card setup-card" style="width:min(400px,100%)">
      <div class="lockup"><img src="/static/img/logo-mark.svg" alt="" class="lockup-mark"><div class="lockup-name">HiveControl</div><span class="wordmark lockup-by" role="img" aria-label="sheesh"></span></div>
      <form class="col mt-l" style="gap:14px" @submit.prevent="login">
        <div class="field"><label>Benutzername</label><input class="input" v-model="u" autocomplete="username" autocapitalize="off" autofocus></div>
        <div class="field"><label>Passwort</label><input class="input" type="password" v-model="p" autocomplete="current-password"></div>
        <div v-if="err" class="err-text">{{ err }}</div>
        <button class="btn primary lg" :disabled="busy"><span v-if="busy" class="spinner sm white"></span>Anmelden</button>
      </form>
    </div>
  </div>`,
};
