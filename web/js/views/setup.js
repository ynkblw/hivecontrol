import { state, post, get, genPassword } from '../core.js';

function validNet(n) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\/(\d{1,2}))?$/.exec(n);
  if (!m || m.slice(1, 5).some(o => +o > 255)) return false;
  const prefix = m[5] === undefined ? 24 : +m[5];
  return prefix >= 20 && prefix <= 32;
}

const STEPS = ['Start', 'Zugang', 'Grundlagen', 'System & WLAN', 'Mesh', 'Fertig'];
const S = { WELCOME: 0, ACCOUNT: 1, BASICS: 2, NETWORK: 3, MESH: 4, DONE: 5 };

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
    remaining() { return STEPS.length - 1 - this.step; },
    backhaulLabel() { return { auto: 'LAN + WLAN-Mesh', lan: 'Nur LAN', mesh: 'Mesh dediziert' }[this.f.backhaul]; },
    securityLabel() { return { wpa2: 'WPA2', wpa2wpa3: 'WPA2/WPA3', wpa3: 'WPA3', open: 'Offen' }[this.f.wifi_security]; },
    nextLabel() {
      if (this.step === S.BASICS) return 'Verstanden, weiter';
      if (this.step === S.MESH) return 'Speichern & abschließen';
      return 'Weiter';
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
        if (!f.site_name.trim()) return (this.err = 'Bitte einen Namen für das System angeben');
        if (f.ssid && f.wifi_security !== 'open' && f.passphrase.length < 8) return (this.err = 'WLAN-Passwort: mindestens 8 Zeichen');
        const bad = this.netList.find(n => !validNet(n));
        if (bad) return (this.err = `Ungültiger IP-Bereich: ${bad} (Beispiel: 192.168.1.0/24, höchstens /20)`);
        if (!f.hive_name) f.hive_name = this.hiveDefault;
      }
      if (this.step === S.MESH) {
        if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/.test(f.hive_name)) return (this.err = 'Hive-Name: Buchstaben, Ziffern, - und _ (max. 32)');
        if (f.hive_name.toLowerCase() === 'hive0') return (this.err = "'hive0' ist reserviert – bitte anderen Namen wählen");
        if (f.hive_password.length < 8) return (this.err = 'Hive-Passwort: mindestens 8 Zeichen');
        if (f.device_password.length < 8) return (this.err = 'Geräte-Passwort: mindestens 8 Zeichen');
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
      <!-- timeline -->
      <div class="timeline">
        <div v-for="(label, i) in STEPS" :key="i" class="tl-step" :class="{done: i < step || step === S.DONE, cur: i === step && step !== S.DONE, click: i < step && step !== S.DONE}" @click="goto(i)">
          <div class="tl-dot"><icon v-if="i < step || step === S.DONE" name="check" size="13"/><span v-else>{{ i + 1 }}</span></div>
          <div class="tl-label">{{ label }}</div>
        </div>
      </div>
      <div v-if="step !== S.DONE" class="tl-sub">Schritt {{ step + 1 }} von {{ STEPS.length }}<template v-if="remaining > 1"> · danach noch {{ remaining }} Schritte</template><template v-else-if="remaining === 1"> · danach nur noch die Zusammenfassung</template></div>

      <div v-if="step !== S.DONE && step !== S.WELCOME" class="safe-note">
        <icon name="shield" size="18"/>
        <div><b>Deine Access Points bleiben unverändert.</b> Der Assistent speichert nur Einstellungen im Controller.
          An einem AP wird erst etwas geändert, wenn du ihn nach der Einrichtung ausdrücklich <b>übernimmst</b>.</div>
      </div>

      <!-- 1: welcome -->
      <template v-if="step === S.WELCOME">
        <div class="lockup"><img src="/static/img/logo-mark.svg" alt="" class="lockup-mark"><div class="lockup-name">HiveControl</div><span class="wordmark lockup-by" role="img" aria-label="sheesh"></span></div>
        <h1 class="center">Willkommen</h1>
        <p class="lead center">Verwalte deine Aerohive AP230 Access Points so einfach wie ein modernes WLAN-System: Netzwerke anlegen, Mesh einrichten, Geräte live überwachen.</p>
        <div class="col" style="gap:12px">
          <div class="row"><span class="dot green"></span><span>Automatische Erkennung neuer Access Points</span></div>
          <div class="row"><span class="dot blue"></span><span>WLANs, Mesh und Ports per Klick – die CLI-Konfiguration entsteht automatisch</span></div>
          <div class="row"><span class="dot orange"></span><span>Sicheres Anwenden mit automatischem Rollback</span></div>
        </div>
        <div class="safe-note mt-l" style="margin-bottom:0"><icon name="shield" size="18"/>
          <div><b>Deine Access Points bleiben während der Einrichtung unverändert.</b> Der Assistent speichert nur Einstellungen im Controller.
            An einem AP wird erst etwas geändert, wenn du ihn danach ausdrücklich <b>übernimmst</b>.</div></div>
        <div class="mt"><button class="btn primary lg" style="width:100%" @click="step = S.ACCOUNT">Einrichtung starten</button></div>
        <div class="tiny muted center mt-s">Dauert etwa 2 Minuten. Alles lässt sich später ändern.</div>
      </template>

      <!-- 2: account -->
      <template v-if="step === S.ACCOUNT">
        <h1>Controller-Zugang</h1>
        <p class="lead">Mit diesem Konto meldest du dich an dieser Weboberfläche an. Es ist <b>nicht</b> das Passwort deiner Access Points.</p>
        <div class="col" style="gap:14px">
          <div class="field"><label>Benutzername</label><input class="input" v-model="f.username" autocomplete="username"></div>
          <div class="field"><label>Passwort</label><input class="input" type="password" v-model="f.password" autocomplete="new-password" placeholder="Mindestens 8 Zeichen"></div>
          <div class="field"><label>Passwort wiederholen</label><input class="input" type="password" v-model="f.password2" autocomplete="new-password" @keyup.enter="next"></div>
        </div>
      </template>

      <!-- 3: basics -->
      <template v-if="step === S.BASICS">
        <h1>Kurz erklärt: System &amp; WLAN</h1>
        <p class="lead">Bevor du dein Netzwerk anlegst – so sind die Einstellungen aufgebaut.</p>
        <div class="explain-diagram" aria-hidden="true">
          <div class="ed-system">
            <span class="ed-tag"><icon name="systems" size="13"/>System „Büro“</span>
            <div class="ed-wifis"><span class="ed-wifi"><icon name="wifi" size="13"/>Büro-WLAN</span><span class="ed-wifi"><icon name="wifi" size="13"/>Gäste</span></div>
            <div class="ed-caption">werden von allen Access Points ausgestrahlt</div>
            <div class="ed-aps">
              <div class="ed-ap" v-for="n in ['AP Flur', 'AP Küche', 'AP Lager']"><div class="ap-ico online"></div><span>{{ n }}</span></div>
            </div>
          </div>
        </div>
        <div class="explain">
          <div class="ex-ico" style="background:var(--accent-soft);color:var(--accent)"><icon name="systems"/></div>
          <div><div class="ex-title">System = ein Standort</div>
            <div class="ex-text">Ein System fasst alle Access Points zusammen, die gemeinsam ein Netz bilden – z. B. „Büro“ oder „Zuhause“.
              Alle APs eines Systems teilen sich WLANs, Funk- und Mesh-Einstellungen sowie ihr Admin-Passwort.
              Für weitere Standorte legst du später einfach weitere Systeme an; jedes lässt sich als Datei sichern und wiederherstellen.</div></div>
        </div>
        <div class="explain">
          <div class="ex-ico" style="background:var(--green-soft);color:var(--green)"><icon name="wifi"/></div>
          <div><div class="ex-title">WLAN = das Funknetz für deine Geräte</div>
            <div class="ex-text">Ein WLAN besteht aus Name (SSID) und Passwort – das, was dein Handy oder Laptop in der WLAN-Liste sieht.
              Jedes WLAN wird von <b>allen</b> Access Points des Systems ausgestrahlt; Geräte wechseln beim Herumlaufen automatisch zum nächsten AP.
              Pro System sind mehrere WLANs möglich, etwa eines für Gäste.</div></div>
        </div>
        <div class="tiny muted mt-s">Im übernächsten Schritt geht es um den <b>Hive</b>: So nennt Aerohive die Gruppe der APs eines Systems, die sich untereinander – per Kabel oder Funk (Mesh) – verbinden.</div>
      </template>

      <!-- 4: network -->
      <template v-if="step === S.NETWORK">
        <h1>Dein System &amp; erstes WLAN</h1>
        <p class="lead">Gib deinem System einen Namen und lege direkt dein erstes WLAN an.</p>
        <div class="col" style="gap:14px">
          <div class="field"><label>Name des Systems</label><input class="input" v-model="f.site_name" placeholder="z. B. Büro, Zuhause">
            <div class="hint">Meist der Standort, an dem die Access Points hängen.</div></div>
          <div class="sep" style="margin:4px 0"></div>
          <div class="field"><label>WLAN-Name (SSID)</label><input class="input" v-model="f.ssid" placeholder="z. B. Büro-WLAN (optional)" maxlength="32">
            <div class="hint">Optional – weitere WLANs kannst du jederzeit unter „WLANs“ anlegen.</div></div>
          <template v-if="f.ssid">
            <div class="field"><label>Sicherheit</label>
              <seg v-model="f.wifi_security" block :options="[{value:'wpa2',label:'WPA2'},{value:'wpa2wpa3',label:'WPA2/WPA3'},{value:'wpa3',label:'WPA3'},{value:'open',label:'Offen'}]"/></div>
            <div class="field" v-if="f.wifi_security !== 'open'"><label>WLAN-Passwort</label><password-input v-model="f.passphrase" generate placeholder="Mindestens 8 Zeichen"/></div>
          </template>
          <template v-if="net.isolated">
            <div class="sep" style="margin:4px 0"></div>
            <div class="field"><label>IP-Bereich deiner Access Points</label><input class="input mono" v-model="net.value" placeholder="z. B. 192.168.1.0/24">
              <div class="hint">HiveControl läuft offenbar in Docker Desktop (Windows/macOS) und kann dein Heimnetz nicht selbst erkennen.
                Gib den Bereich an, in dem nach Access Points gesucht werden soll – meist wie die IP deines Computers mit .0/24 am Ende.</div></div>
          </template>
          <div v-else-if="net.auto.length" class="tiny muted">Access Points werden automatisch in {{ net.auto.join(', ') }} gesucht (änderbar unter Einstellungen).</div>
        </div>
      </template>

      <!-- 5: mesh -->
      <template v-if="step === S.MESH">
        <h1>Mesh &amp; Sicherheit</h1>
        <p class="lead">Alle Access Points eines Systems bilden einen gemeinsamen <b>Hive</b>. Wähle, wie sie miteinander verbunden sind.</p>
        <div class="col" style="gap:10px">
          <div class="choice" :class="{on: f.backhaul==='auto'}" @click="f.backhaul='auto'"><div class="c-ico"><icon name="mesh"/></div>
            <div><div class="c-title">LAN + WLAN-Mesh <span class="badge blue">Empfohlen</span></div><div class="c-desc">Per Kabel verbundene APs nutzen das LAN, alle anderen verbinden sich drahtlos. Fällt ein Kabel aus, übernimmt das Mesh.</div></div></div>
          <div class="choice" :class="{on: f.backhaul==='lan'}" @click="f.backhaul='lan'"><div class="c-ico"><icon name="cable"/></div>
            <div><div class="c-title">Nur LAN</div><div class="c-desc">Alle APs hängen am Kabel. Das 5-GHz-Funkmodul steht vollständig den Clients zur Verfügung.</div></div></div>
          <div class="choice" :class="{on: f.backhaul==='mesh'}" @click="f.backhaul='mesh'"><div class="c-ico"><icon name="radio"/></div>
            <div><div class="c-title">Mesh dediziert</div><div class="c-desc">5 GHz wird ausschließlich als Funkstrecke zwischen den APs genutzt, Clients nur über 2,4 GHz.</div></div></div>
        </div>
        <div class="form-grid mt">
          <div class="field"><label>Hive-Name</label><input class="input" v-model="f.hive_name"></div>
          <div class="field"><label>Hive-Passwort</label><password-input v-model="f.hive_password" generate/></div>
          <div class="field full"><label>Admin-/SSH-Passwort für alle Access Points</label><password-input v-model="f.device_password" generate/>
            <div class="hint">Wird erst beim Übernehmen eines APs gesetzt und ersetzt dort das Standard-Passwort „aerohive“.</div></div>
        </div>
        <label class="checkbox mt-s"><input type="checkbox" v-model="f.disable_cloud"><span>Cloud-Verbindung der APs (CAPWAP zu ExtremeCloud) deaktivieren</span></label>
      </template>

      <!-- 6: done -->
      <template v-if="step === S.DONE">
        <div class="hero-ico" style="margin-top:22px;background:linear-gradient(145deg,#34c759,#1f9d35);box-shadow:0 8px 24px rgba(52,199,89,.35)"><icon name="check"/></div>
        <h1>Einrichtung abgeschlossen</h1>
        <p class="lead">Deine Einstellungen sind im Controller gespeichert.</p>
        <div class="safe-note"><icon name="shield" size="18"/>
          <div><b>An deinen Access Points wurde noch nichts verändert.</b> Das passiert erst, wenn du einen AP übernimmst.</div></div>
        <div class="card card-pad summary">
          <div class="kv">
            <span class="k">System</span><span class="v">{{ f.site_name }}</span>
            <span class="k">WLAN</span><span class="v">{{ f.ssid ? f.ssid + ' (' + securityLabel + ')' : 'noch keins – später unter „WLANs“' }}</span>
            <span class="k">Hive</span><span class="v">{{ f.hive_name }} · {{ backhaulLabel }}</span>
            <span class="k">AP-Passwort</span><span class="v">wird beim Übernehmen gesetzt</span>
            <span class="k">AP-Suche in</span><span class="v">{{ (netList.length ? netList : net.auto).join(', ') || 'noch kein Netz – unter Einstellungen festlegen' }}</span>
          </div>
        </div>
        <div class="section-title mt">So geht es weiter</div>
        <ol class="next-steps">
          <li>Access Point auf Werkseinstellungen ans Netzwerk anschließen – er erscheint automatisch unter <b>Geräte → Neu gefunden</b>.<span v-if="found" class="badge green" style="margin-left:6px">{{ found }} bereits gefunden</span></li>
          <li>Auf <b>Übernehmen</b> klicken. Erst jetzt überträgt HiveControl Passwort, Hive und WLANs auf diesen AP – mit automatischem Rollback, falls etwas schiefgeht.</li>
        </ol>
        <button class="btn primary lg mt" style="width:100%" @click="done">{{ found ? 'Gefundene Access Points ansehen' : 'Zur Übersicht' }}</button>
      </template>

      <div v-if="err" class="err-text mt">{{ err }}</div>
      <div class="row mt-l" v-if="step > S.WELCOME && step < S.DONE">
        <button class="btn ghost" @click="step--; err=''">Zurück</button><div class="spacer"></div>
        <button class="btn primary" :disabled="busy" @click="next"><span v-if="busy" class="spinner sm white"></span>{{ nextLabel }}</button>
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
      <h1 class="center">Anmelden</h1>
      <p class="lead center">Melde dich an, um deine Access Points zu verwalten.</p>
      <form class="col" style="gap:14px" @submit.prevent="login">
        <div class="field"><label>Benutzername</label><input class="input" v-model="u" autocomplete="username" autofocus></div>
        <div class="field"><label>Passwort</label><input class="input" type="password" v-model="p" autocomplete="current-password"></div>
        <div v-if="err" class="err-text">{{ err }}</div>
        <button class="btn primary lg" :disabled="busy"><span v-if="busy" class="spinner sm white"></span>Anmelden</button>
      </form>
    </div>
  </div>`,
};
