import { setSite, navigate, setTheme, install, currentSite } from '../core.js';

// Everything that has no place in the tab bar of the phone layout.
export const MoreView = {
  emits: ['logout'],
  data() { return { sites: false, guide: false, install, ios: /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1), secure: window.isSecureContext }; },
  computed: {
    site() { return currentSite(); },
    groups() { return [['wifi'], ['health', 'log'], ['systems', 'settings']]; },
  },
  methods: {
    setTheme, navigate,
    pick(s) { setSite(s.id); this.sites = false; },
    async installApp() {
      if (!install.prompt) { this.guide = true; return; }
      const p = install.prompt; install.prompt = null; await p.prompt();
    },
  },
  template: `
  <div class="more">
    <div class="card list"><button class="l-row" @click="sites = true"><span class="site-ico">{{ (site?.name || '?').slice(0, 1).toUpperCase() }}</span>
      <span class="l-text"><span class="bold">{{ site?.name || '–' }}</span><span class="small muted">System</span></span><icon name="chevdown" size="17"/></button></div>
    <div v-for="g in groups" class="card list"><button v-for="k in g" :key="k" class="l-row" @click="navigate(k)"><span class="l-ico"><icon :name="ROUTES[k].icon" size="18"/></span><span class="l-text">{{ ROUTES[k].title }}</span><icon name="chevron" size="17"/></button></div>
    <div class="card list">
      <div class="l-row"><span class="l-ico"><icon name="moon" size="18"/></span><span class="l-text">Design</span><seg :model-value="state.theme" @update:model-value="setTheme" :options="[{value:'auto',label:'Auto'},{value:'light',label:'Hell'},{value:'dark',label:'Dunkel'}]"/></div>
      <button v-if="!install.standalone" class="l-row" @click="installApp"><span class="l-ico"><icon name="phone" size="18"/></span><span class="l-text">Als App installieren</span><icon name="chevron" size="17"/></button>
    </div>
    <div class="card list"><button class="l-row danger" @click="$emit('logout')"><span class="l-ico"><icon name="logout" size="18"/></span><span class="l-text">Abmelden</span><span class="small muted">{{ state.user }}</span></button></div>

    <modal v-if="sites" title="System wählen" @close="sites = false"><div class="list flat">
      <button v-for="s in state.sites" :key="s.id" class="l-row" @click="pick(s)"><span class="site-ico">{{ s.name.slice(0, 1).toUpperCase() }}</span><span class="l-text">{{ s.name }}<span class="small muted">{{ s.online }} von {{ s.devices }} APs online</span></span><icon v-if="s.id === state.siteId" name="check" size="18" style="color:var(--accent)"/></button></div></modal>
    <modal v-if="guide" title="Als App installieren" @close="guide = false">
      <ol class="next-steps"><template v-if="ios"><li>In Safari auf <b>Teilen</b> tippen.</li><li><b>Zum Home-Bildschirm</b> wählen.</li></template>
        <template v-else><li>Browsermenü öffnen.</li><li><b>App installieren</b> oder <b>Zum Startbildschirm</b> wählen.</li></template></ol>
      <div v-if="!ios && !secure" class="small muted mt">Ohne HTTPS legt Android nur eine Verknüpfung mit Adressleiste an.</div>
    </modal>
  </div>`,
};
