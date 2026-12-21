// HiveControl – application shell
import {
  state, get, post, dismiss, refreshSites, refreshDevices, refreshDiscovery, setSite, currentSite, startPolling,
  applyTheme, navigate, parseHash, SECURITY_LABEL, BANDS_LABEL, RADIO_BAND_LABEL,
} from './core.js';
import { registerUi } from './ui.js';
import { SetupView, LoginView } from './views/setup.js';
import { DashboardView } from './views/dashboard.js';
import { DevicesView } from './views/devices.js';
import { DeviceDrawer } from './views/device.js';
import { WifiView } from './views/wifi.js';
import { NetworkView } from './views/network.js';
import { SpeedtestView } from './views/speedtest.js';
import { SystemsView } from './views/systems.js';
import { HealthView, LogView, SettingsView } from './views/health.js';
import { MoreView } from './views/more.js';
import { TuneBanner } from './views/network.js';

const ROUTES = {
  dashboard: { view: 'DashboardView', title: 'Übersicht', icon: 'dashboard' },
  devices: { view: 'DevicesView', title: 'Geräte', icon: 'ap' },
  wifi: { view: 'WifiView', title: 'WLANs', icon: 'wifi' },
  network: { view: 'NetworkView', title: 'Netzwerk', icon: 'mesh' },
  speedtest: { view: 'SpeedtestView', title: 'Speedtest', icon: 'speed' },
  health: { view: 'HealthView', title: 'SSH-Verbindungen', icon: 'health' },
  log: { view: 'LogView', title: 'Protokoll', icon: 'log' },
  systems: { view: 'SystemsView', title: 'Systeme', icon: 'systems' },
  settings: { view: 'SettingsView', title: 'Einstellungen', icon: 'settings' },
  more: { view: 'MoreView', title: 'Mehr', icon: 'more' },
};
const MAIN = ['dashboard', 'devices', 'wifi', 'network', 'speedtest'];
const ADMIN = ['health', 'log', 'systems', 'settings'];
const TABS = ['dashboard', 'devices', 'network', 'speedtest', 'more'];

const Root = {
  components: { SetupView, LoginView, DashboardView, DevicesView, DeviceDrawer, WifiView, NetworkView, SpeedtestView, SystemsView, HealthView, LogView, SettingsView, MoreView, TuneBanner },
  data() { return { siteMenu: false, booted: false, MAIN, ADMIN, TABS }; },
  computed: {
    route() { return ROUTES[state.route.name] || ROUTES.dashboard; },
    tab() { return TABS.includes(state.route.name) ? state.route.name : 'more'; },
    site() { return currentSite(); },
    newCount() { return state.discovered.filter(d => d.status === 'factory').length; },
    offlineCount() { return state.devices.filter(d => d.mac && d.state !== 'online').length; },
    clientCount() { return state.devices.reduce((a, d) => a + (d.clients || 0), 0); },
    runningJobs() { return state.jobs.filter(j => j.status === 'running'); },
  },
  async mounted() {
    applyTheme();
    parseHash();
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
    document.addEventListener('click', e => { if (!e.target.closest('.site-switch')) this.siteMenu = false; });
    await this.boot();
  },
  watch: {
    'state.authed'(v, old) { if (v && !old) this.afterLogin(); },
  },
  methods: {
    navigate,
    async boot() {
      try {
        const st = await get('/api/setup/status');
        state.needsSetup = st.needs_setup;
        if (!st.needs_setup) {
          try { const me = await get('/api/auth/me'); state.user = me.username; state.authed = true; } catch (e) { state.authed = false; }
        }
      } catch (e) { /* controller unreachable – show login */ }
      state.ready = true;
    },
    async afterLogin() {
      state.needsSetup = false;
      await refreshSites();
      await Promise.all([refreshDevices(), refreshDiscovery()]);
      if (!this.booted) { startPolling(); this.booted = true; }
    },
    pickSite(s) { setSite(s.id); this.siteMenu = false; refreshDevices(); },
    async logout() { try { await post('/api/auth/logout'); } catch (e) { /* ignore */ } state.authed = false; state.user = null; },
    toastIcon(k) { return { ok: 'check', error: 'alert', warn: 'alert', info: 'info' }[k] || 'info'; },
    toastColor(k) { return { ok: 'var(--green)', error: 'var(--red)', warn: 'var(--orange)', info: 'var(--accent)' }[k]; },
  },
  template: `
  <div v-if="!state.ready" class="center" style="padding-top:30vh"><div class="spinner" style="margin:auto"></div></div>
  <setup-view v-else-if="state.needsSetup"/>
  <login-view v-else-if="!state.authed"/>
  <div v-else class="app">
    <aside class="sidebar">
      <div class="brand"><img class="brand-mark" src="/static/img/logo-mark.svg" alt=""><div><div class="brand-name">HiveControl</div><span class="wordmark brand-by" role="img" aria-label="sheesh"></span></div></div>
      <div class="site-switch">
        <button class="site-btn" @click.stop="siteMenu = !siteMenu">
          <div class="site-ico">{{ (site?.name || '?').slice(0, 1).toUpperCase() }}</div>
          <div style="flex:1;min-width:0"><div class="lbl">System</div><div class="nm">{{ site?.name || '–' }}</div></div>
          <icon name="chevdown" size="16" style="color:var(--text-3)"/></button>
        <div v-if="siteMenu" class="menu">
          <div v-for="s in state.sites" :key="s.id" class="menu-item" :class="{active: s.id === state.siteId}" @click="pickSite(s)">
            <span class="dot" :class="s.devices && s.online === s.devices ? 'green' : s.devices ? 'orange' : ''"></span>
            <span style="flex:1" class="ellipsis">{{ s.name }}</span><span class="tiny muted">{{ s.online }}/{{ s.devices }}</span></div>
          <div class="menu-sep"></div>
          <div class="menu-item" @click="navigate('systems'); siteMenu = false"><icon name="systems" size="16"/>Systeme verwalten</div>
        </div>
      </div>
      <a v-for="key in MAIN" :key="key" class="nav-item" :class="{active: state.route.name === key}" @click="navigate(key)">
        <icon :name="ROUTES[key].icon"/>{{ ROUTES[key].title }}
        <span v-if="key === 'devices' && newCount" class="nav-badge orange">{{ newCount }} neu</span>
        <span v-else-if="key === 'devices' && offlineCount" class="nav-badge orange">{{ offlineCount }} offline</span>
        <span v-else-if="key === 'network' && clientCount" class="nav-badge" title="Clients">{{ clientCount }}</span></a>
      <div class="nav-section">Verwaltung</div>
      <a v-for="key in ADMIN" :key="key" class="nav-item" :class="{active: state.route.name === key}" @click="navigate(key)">
        <icon :name="ROUTES[key].icon"/>{{ ROUTES[key].title }}</a>
      <div class="sidebar-foot">
        <div v-if="runningJobs.length" class="nav-item" style="cursor:default"><span class="spinner sm"></span><span class="small">{{ runningJobs[0].title }}</span></div>
        <div class="nav-item" @click="logout"><icon name="logout"/>Abmelden<span class="tiny muted" style="margin-left:auto">{{ state.user }}</span></div>
      </div>
    </aside>
    <main class="main">
      <div class="topbar"><button v-if="tab === 'more' && state.route.name !== 'more'" class="back" aria-label="Zurück" @click="navigate('more')"><icon name="chevron" size="22"/></button>
        <h1>{{ route.title }}</h1><div class="spacer"></div><span class="small muted ellipsis m-only">{{ site?.name }}</span></div>
      <div class="content"><tune-banner :tuning="site?.tuning"/><component :is="route.view" :key="state.route.name" @logout="logout"/></div>
    </main>
    <nav class="tabbar">
      <button v-for="key in TABS" :key="key" :class="{on: tab === key}" @click="navigate(key)">
        <span class="tb-ico"><icon :name="ROUTES[key].icon" size="24"/><i v-if="key === 'devices' && (newCount || offlineCount)">{{ newCount || offlineCount }}</i></span>{{ ROUTES[key].title }}</button>
    </nav>
    <device-drawer v-if="state.drawerDevice" :id="state.drawerDevice"/>
  </div>
  <div class="toasts">
    <div v-for="t in state.toasts" :key="t.id" class="toast" @click="dismiss(t.id)">
      <span v-if="t.kind === 'job'" class="spinner" style="margin-top:2px"></span>
      <div v-else class="t-ico" :style="{background: toastColor(t.kind)}"><icon :name="toastIcon(t.kind)"/></div>
      <div style="flex:1;min-width:0"><div class="t-title">{{ t.title }}</div><div v-if="t.msg" class="t-msg">{{ t.msg }}</div></div>
    </div>
  </div>`,
};

const app = Vue.createApp(Root);
registerUi(app);
Object.assign(app.config.globalProperties, { state, navigate, dismiss, ROUTES, SECURITY_LABEL, BANDS_LABEL, RADIO_BAND_LABEL });
app.mount('#app');
