// HiveControl – application shell
import {
  state, get, post, dismiss, refreshSites, refreshDevices, refreshDiscovery, setSite, currentSite, startPolling,
  applyTheme, navigate, parseHash, SECURITY_LABEL, BANDS_LABEL, BACKHAUL_LABEL,
} from './core.js';
import { registerUi } from './ui.js';
import { SetupView, LoginView } from './views/setup.js';
import { DashboardView } from './views/dashboard.js';
import { DevicesView } from './views/devices.js';
import { DeviceDrawer } from './views/device.js';
import { WifiView } from './views/wifi.js';
import { MeshView } from './views/mesh.js';
import { ClientsView } from './views/clients.js';
import { SystemsView } from './views/systems.js';
import { HealthView, LogView, SettingsView } from './views/health.js';

const ROUTES = {
  dashboard: { view: 'DashboardView', title: 'Übersicht', icon: 'dashboard' },
  devices: { view: 'DevicesView', title: 'Geräte', icon: 'ap' },
  wifi: { view: 'WifiView', title: 'WLANs', icon: 'wifi' },
  mesh: { view: 'MeshView', title: 'Mesh & Hive', icon: 'mesh' },
  clients: { view: 'ClientsView', title: 'Clients', icon: 'clients' },
  health: { view: 'HealthView', title: 'SSH-Verbindungen', icon: 'health' },
  log: { view: 'LogView', title: 'Protokoll', icon: 'log' },
  systems: { view: 'SystemsView', title: 'Systeme', icon: 'systems' },
  settings: { view: 'SettingsView', title: 'Einstellungen', icon: 'settings' },
};

const Root = {
  components: { SetupView, LoginView, DashboardView, DevicesView, DeviceDrawer, WifiView, MeshView, ClientsView, SystemsView, HealthView, LogView, SettingsView },
  data() { return { siteMenu: false, booted: false }; },
  computed: {
    route() { return ROUTES[state.route.name] || ROUTES.dashboard; },
    site() { return currentSite(); },
    newCount() { return state.discovered.filter(d => d.status === 'factory').length; },
    deviceCount() { return state.devices.filter(d => d.mac).length; },
    offlineCount() { return state.devices.filter(d => d.mac && d.state !== 'online').length; },
    clientCount() { return state.devices.reduce((a, d) => a + (d.clients || 0), 0); },
    runningJobs() { return state.jobs.filter(j => j.status === 'running'); },
    subtitle() {
      const s = this.site; if (!s) return '';
      switch (state.route.name) {
        case 'dashboard': return `${s.name} · Hive „${s.hive}“`;
        case 'devices': return `${this.deviceCount} Access Point(s) in ${s.name}`;
        case 'wifi': return `${s.wifi} WLAN(s) · ${s.name}`;
        case 'mesh': return `Backhaul: ${BACKHAUL_LABEL[s.backhaul] || '–'}`;
        case 'clients': return `${this.clientCount} verbunden`;
        case 'health': return 'Persistente Management-Sitzungen zu den Access Points';
        case 'log': return `Ereignisse in ${s.name}`;
        case 'systems': return 'Standorte, Vorlagen, Import & Export';
        case 'settings': return 'Controller';
        default: return '';
      }
    },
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
      <a v-for="(r, key) in {dashboard: ROUTES.dashboard, devices: ROUTES.devices, wifi: ROUTES.wifi, mesh: ROUTES.mesh, clients: ROUTES.clients}" :key="key"
         class="nav-item" :class="{active: state.route.name === key}" @click="navigate(key)">
        <icon :name="r.icon"/>{{ r.title }}
        <span v-if="key === 'devices' && newCount" class="nav-badge orange" title="Neu gefundene Geräte">{{ newCount }} neu</span>
        <span v-else-if="key === 'devices' && offlineCount" class="nav-badge orange">{{ offlineCount }} offline</span>
        <span v-else-if="key === 'clients' && clientCount" class="nav-badge">{{ clientCount }}</span></a>
      <div class="nav-section">Verwaltung</div>
      <a v-for="key in ['health', 'log', 'systems', 'settings']" :key="key" class="nav-item" :class="{active: state.route.name === key}" @click="navigate(key)">
        <icon :name="ROUTES[key].icon"/>{{ ROUTES[key].title }}</a>
      <div class="sidebar-foot">
        <div v-if="runningJobs.length" class="nav-item" style="cursor:default"><span class="spinner sm"></span><span class="small">{{ runningJobs[0].title }}</span></div>
        <div class="nav-item" @click="logout"><icon name="logout"/>Abmelden<span class="tiny muted" style="margin-left:auto">{{ state.user }}</span></div>
      </div>
    </aside>
    <main class="main">
      <div class="topbar"><div><h1>{{ route.title }}</h1><div class="sub">{{ subtitle }}</div></div><div class="spacer"></div></div>
      <div class="content"><component :is="route.view" :key="state.route.name"/></div>
    </main>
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
Object.assign(app.config.globalProperties, { state, navigate, dismiss, ROUTES, SECURITY_LABEL, BANDS_LABEL, BACKHAUL_LABEL });
app.mount('#app');
