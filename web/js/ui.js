// Shared UI components and icons
import { signalQuality, copyText, genPassword, openSheet } from './core.js';

const P = {
  dashboard: '<rect x="3" y="3" width="7.5" height="7.5" rx="2"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="2"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="2"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="2"/>',
  ap: '<rect x="3.5" y="3.5" width="17" height="17" rx="5"/><circle cx="12" cy="12" r="2.2"/>',
  wifi: '<path d="M2.5 9a14 14 0 0 1 19 0"/><path d="M5.5 12.5a9.5 9.5 0 0 1 13 0"/><path d="M8.7 15.9a5 5 0 0 1 6.6 0"/><circle cx="12" cy="19.2" r="1.2" fill="currentColor"/>',
  mesh: '<circle cx="12" cy="5" r="2.3"/><circle cx="5" cy="18" r="2.3"/><circle cx="19" cy="18" r="2.3"/><path d="M10.8 7 6.2 16M13.2 7l4.6 9M7.3 18h9.4"/>',
  clients: '<rect x="3" y="5" width="13" height="9.5" rx="1.6"/><path d="M1.5 17.5h16"/><rect x="18" y="8" width="4.5" height="10" rx="1.2"/>',
  systems: '<path d="M12 3 3 7.5l9 4.5 9-4.5z"/><path d="m3 12 9 4.5 9-4.5"/><path d="m3 16.5 9 4.5 9-4.5"/>',
  health: '<path d="M3 12h4l2.5-6 4 12 2.5-6H21"/>',
  settings: '<circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  terminal: '<rect x="2.5" y="4" width="19" height="16" rx="3"/><path d="m7 9.5 3 2.5-3 2.5M12.5 15h4.5"/>',
  log: '<path d="M8 6h13M8 12h13M8 18h13"/><circle cx="3.6" cy="6" r="1.1" fill="currentColor"/><circle cx="3.6" cy="12" r="1.1" fill="currentColor"/><circle cx="3.6" cy="18" r="1.1" fill="currentColor"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.6-4.4L4 8"/><path d="M4 3.5V8h4.5"/><path d="M4 13a8 8 0 0 0 14.6 4.4L20 16"/><path d="M20 20.5V16h-4.5"/>',
  download: '<path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5"/><path d="M4.5 16.5V19a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5v-2.5"/>',
  upload: '<path d="M12 15V4m0 0L7.5 8.5M12 4l4.5 4.5"/><path d="M4.5 16.5V19a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5v-2.5"/>',
  trash: '<path d="M4 7h16M9.5 7V4.5h5V7M6 7l1 12.5a1.5 1.5 0 0 0 1.5 1.4h7a1.5 1.5 0 0 0 1.5-1.4L18 7"/>',
  edit: '<path d="M4 20h4L18.5 9.5a2.1 2.1 0 0 0-3-3L5 17v3z"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  alert: '<path d="M12 3.5 2.5 20h19z"/><path d="M12 10v4.5"/><circle cx="12" cy="17.3" r=".9" fill="currentColor"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5"/><circle cx="12" cy="7.8" r=".9" fill="currentColor"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  chevdown: '<path d="m6 9 6 6 6-6"/>',
  lock: '<rect x="4.5" y="10.5" width="15" height="10" rx="2.5"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>',
  unlock: '<rect x="4.5" y="10.5" width="15" height="10" rx="2.5"/><path d="M8 10.5V7.5a4 4 0 0 1 7.7-1.5"/>',
  eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  eyeoff: '<path d="M3 3l18 18"/><path d="M10.6 5.1A10 10 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4M6.6 6.6C3.8 8.4 2 12 2 12s3.6 7 10 7a9.7 9.7 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  copy: '<rect x="8.5" y="8.5" width="12" height="12" rx="2.5"/><path d="M15.5 8.5V5.5a2 2 0 0 0-2-2h-8a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h3"/>',
  dice: '<rect x="3.5" y="3.5" width="17" height="17" rx="4"/><circle cx="8.5" cy="8.5" r="1.2" fill="currentColor"/><circle cx="15.5" cy="15.5" r="1.2" fill="currentColor"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/>',
  power: '<path d="M12 3v8"/><path d="M6.3 6.8a8 8 0 1 0 11.4 0"/>',
  link: '<path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1"/>',
  bulb: '<path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.6 10.8c.7.6 1.1 1.4 1.1 2.2h5c0-.8.4-1.6 1.1-2.2A6 6 0 0 0 12 3z"/>',
  port: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M8 19v-4h8v4M9.5 9.5h5"/>',
  radio: '<circle cx="12" cy="12" r="2"/><path d="M7.8 7.8a6 6 0 0 0 0 8.4M16.2 7.8a6 6 0 0 1 0 8.4M5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14"/>',
  key: '<circle cx="8" cy="15" r="4.5"/><path d="m11.2 11.8 8.3-8.3M16.5 6.5l2.5 2.5M14 9l2 2"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  cable: '<path d="M4 4v5a3 3 0 0 0 3 3h10a3 3 0 0 1 3 3v5"/><rect x="2" y="2" width="4" height="3" rx=".8"/><rect x="18" y="19" width="4" height="3" rx=".8"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
  logout: '<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3"/><path d="M10 16.5 5.5 12 10 7.5M5.5 12H15"/>',
  qr: '<rect x="3.5" y="3.5" width="7" height="7" rx="1.2"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.2"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.2"/><path d="M14 14h2.5v2.5H14zM18 18h2.5v2.5H18zM18 14h2.5M14 18v2.5"/>',
  expand: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  sparkle: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/>',
  cpu: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2.5V6M15 2.5V6M9 18v3.5M15 18v3.5M2.5 9H6M2.5 15H6M18 9h3.5M18 15h3.5"/>',
  shield: '<path d="M12 3 4.5 6v5.5c0 4.5 3.2 8.2 7.5 9.5 4.3-1.3 7.5-5 7.5-9.5V6z"/><path d="m8.8 12 2.2 2.2 4.4-4.4"/>',
  phone: '<rect x="6.5" y="2.5" width="11" height="19" rx="2.6"/><path d="M10.8 18.4h2.4"/>',
  speed: '<path d="M4.2 18a9 9 0 1 1 15.6 0"/><path d="m12 14 4-5"/><circle cx="12" cy="14.2" r="1.4" fill="currentColor"/>',
  server: '<rect x="3.5" y="4" width="17" height="6.8" rx="2"/><rect x="3.5" y="13.2" width="17" height="6.8" rx="2"/><path d="M7 7.4h.01M7 16.6h.01"/>',
  more: '<circle cx="5" cy="12" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><circle cx="19" cy="12" r="1.6" fill="currentColor"/>',
  share: '<path d="M12 14.5V3m0 0L8 7m4-4 4 4"/><path d="M8 10H6.5A1.5 1.5 0 0 0 5 11.5v7A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5v-7a1.5 1.5 0 0 0-1.5-1.5H16"/>',
  swap: '<path d="M7 4 3.5 7.5 7 11M3.5 7.5H17M17 13l3.5 3.5L17 20M20.5 16.5H7"/>',
};

export const Icon = {
  props: { name: String, size: { type: [Number, String], default: null }, stroke: { type: Number, default: 1.8 } },
  computed: { path() { return P[this.name] || ''; } },
  template: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" :stroke-width="stroke" stroke-linecap="round" stroke-linejoin="round"
    :width="size || undefined" :height="size || undefined" v-html="path"></svg>`,
};

export const Toggle = {
  props: { modelValue: Boolean, disabled: Boolean },
  emits: ['update:modelValue'],
  template: `<label class="toggle" :class="{disabled}" @click.stop>
    <input type="checkbox" :checked="modelValue" :disabled="disabled" @change="$emit('update:modelValue', $event.target.checked)">
    <span class="track"></span><span class="knob"></span></label>`,
};

export const Seg = {
  props: { modelValue: [String, Number, Boolean, null], options: Array, block: Boolean, disabled: Boolean },
  emits: ['update:modelValue'],
  template: `<div class="seg" :class="{block}"><button v-for="o in options" :key="String(o.value)" type="button" :disabled="disabled"
      :class="{on: o.value === modelValue}" @click="$emit('update:modelValue', o.value)">{{ o.label }}</button></div>`,
};

export const Modal = {
  props: { title: String, wide: Boolean },
  emits: ['close'],
  mounted() {
    this._k = e => { if (e.key === 'Escape') this.$emit('close'); }; document.addEventListener('keydown', this._k);
    this._s = openSheet(() => this.$emit('close'));
  },
  unmounted() { document.removeEventListener('keydown', this._k); this._s(); },
  template: `<teleport to="body"><div class="overlay top" @click="$emit('close')"></div>
    <div class="modal-wrap" @click.self="$emit('close')"><div class="modal" :class="{wide}">
      <div class="modal-head"><h2>{{ title }}</h2><div class="spacer"></div>
        <button class="btn ghost icon sm" @click="$emit('close')"><icon name="close"/></button></div>
      <div class="modal-body"><slot/></div>
      <div class="modal-foot" v-if="$slots.foot"><slot name="foot"/></div>
    </div></div></teleport>`,
};

export const Signal = {
  props: { rssi: Number, showLabel: Boolean },
  computed: { q() { return signalQuality(this.rssi); } },
  template: `<span class="row" style="gap:7px"><span class="signal" :class="'q' + q.q"><i></i><i></i><i></i><i></i></span>
    <span v-if="showLabel" class="small">{{ rssi != null ? rssi + ' dBm' : '–' }}</span></span>`,
};

export const Bar = {
  props: { value: Number, max: { type: Number, default: 100 }, auto: Boolean },
  computed: {
    pct() { return Math.max(0, Math.min(100, ((this.value || 0) / this.max) * 100)); },
    cls() { if (!this.auto) return ''; return this.pct > 80 ? 'red' : this.pct > 55 ? 'orange' : 'green'; },
  },
  template: `<div class="bar" :class="cls"><i :style="{width: pct + '%'}"></i></div>`,
};

export const Spark = {
  props: { values: Array, height: { type: Number, default: 60 }, color: { type: String, default: 'var(--accent)' }, fill: { type: Boolean, default: true }, max: Number },
  computed: {
    d() {
      const v = (this.values || []).map(x => (x == null ? 0 : x));
      if (v.length < 2) return { line: '', area: '' };
      const w = 300, h = this.height, mx = Math.max(this.max || 0, ...v, 1);
      const pts = v.map((y, i) => [(i / (v.length - 1)) * w, h - 3 - (y / mx) * (h - 8)]);
      const line = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
      return { line, area: `${line} L${w} ${h} L0 ${h} Z` };
    },
    gid() { return 'g' + Math.random().toString(36).slice(2, 8); },
  },
  template: `<svg class="spark" :viewBox="'0 0 300 ' + height" preserveAspectRatio="none" :style="{height: height + 'px'}">
    <defs><linearGradient :id="gid" x1="0" x2="0" y1="0" y2="1"><stop offset="0" :stop-color="color" stop-opacity=".28"/><stop offset="1" :stop-color="color" stop-opacity="0"/></linearGradient></defs>
    <path v-if="fill && d.area" :d="d.area" :fill="'url(#' + gid + ')'"/>
    <path v-if="d.line" :d="d.line" fill="none" :stroke="color" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>
  </svg>`,
};

export const StateBadge = {
  props: { state: String, busy: String },
  computed: {
    m() {
      const map = { online: ['Online', 'green'], connecting: ['Verbinde …', 'blue'], offline: ['Offline', 'red'],
        auth_error: ['Login-Fehler', 'red'], pending: ['Warte …', 'orange'], unassigned: ['Ohne Hardware', 'orange'] };
      return map[this.state] || [this.state, ''];
    },
  },
  template: `<span class="row" style="gap:8px"><span v-if="busy" class="spinner sm"></span><span v-else class="dot" :class="m[1]"></span>
    <span>{{ busy ? 'Wird konfiguriert' : m[0] }}</span></span>`,
};

export const PasswordInput = {
  props: { modelValue: String, placeholder: String, generate: Boolean, readonly: Boolean, invalid: Boolean },
  emits: ['update:modelValue'],
  data() { return { show: false }; },
  methods: {
    gen() { this.$emit('update:modelValue', genPassword(14)); this.show = true; },
    copy() { copyText(this.modelValue || ''); },
  },
  template: `<div class="input-group"><input class="input mono" :class="{invalid}" :type="show ? 'text' : 'password'" :value="modelValue" :readonly="readonly"
      :placeholder="placeholder" autocomplete="new-password" spellcheck="false" @input="$emit('update:modelValue', $event.target.value)" :style="{paddingRight: generate ? '100px' : '70px'}">
    <div class="addon">
      <button v-if="generate" type="button" class="btn ghost sm icon" title="Zufällig erzeugen" @click="gen"><icon name="dice"/></button>
      <button type="button" class="btn ghost sm icon" :title="show ? 'Verbergen' : 'Anzeigen'" @click="show = !show"><icon :name="show ? 'eyeoff' : 'eye'"/></button>
      <button type="button" class="btn ghost sm icon" title="Kopieren" @click="copy"><icon name="copy"/></button>
    </div></div>`,
};

export const QrCode = {
  props: { text: String, size: { type: Number, default: 180 } },
  computed: {
    svg() {
      if (!window.qrcode || !this.text) return '';
      const q = window.qrcode(0, 'M'); q.addData(this.text); q.make();
      const n = q.getModuleCount(), c = this.size / n;
      let p = '';
      for (let r = 0; r < n; r++) for (let col = 0; col < n; col++) if (q.isDark(r, col)) p += `M${(col * c).toFixed(2)} ${(r * c).toFixed(2)}h${c.toFixed(2)}v${c.toFixed(2)}h-${c.toFixed(2)}z`;
      return `<svg width="${this.size}" height="${this.size}" viewBox="0 0 ${this.size} ${this.size}"><path d="${p}" fill="#000"/></svg>`;
    },
  },
  template: `<div class="qr" v-html="svg"></div>`,
};

export const Empty = {
  props: { icon: { type: String, default: 'info' }, title: String, text: String },
  template: `<div class="empty"><div class="e-ico"><icon :name="icon"/></div><h3>{{ title }}</h3><div v-if="text">{{ text }}</div><div v-if="$slots.default" class="mt"><slot/></div></div>`,
};

export const SearchInput = {
  props: { modelValue: String, placeholder: String },
  emits: ['update:modelValue'],
  template: `<div class="search"><icon name="search" size="16"/><input class="input" type="search" :value="modelValue" :placeholder="placeholder" @input="$emit('update:modelValue', $event.target.value)"></div>`,
};

// appears as soon as something was changed; stays in view while scrolling
export const SaveBar = {
  props: { show: Boolean, saving: Boolean },
  emits: ['save', 'reset'],
  template: `<div v-if="show" class="save-bar"><span class="small muted m-hide">Nicht gespeichert</span><div class="spacer m-hide"></div>
    <button class="btn" @click="$emit('reset')">Verwerfen</button>
    <button class="btn primary" :disabled="saving" @click="$emit('save')"><span v-if="saving" class="spinner sm white"></span>Anwenden</button></div>`,
};

export function registerUi(app) {
  app.component('icon', Icon);
  app.component('toggle', Toggle);
  app.component('seg', Seg);
  app.component('modal', Modal);
  app.component('signal', Signal);
  app.component('bar', Bar);
  app.component('spark', Spark);
  app.component('state-badge', StateBadge);
  app.component('password-input', PasswordInput);
  app.component('qr-code', QrCode);
  app.component('empty', Empty);
  app.component('search-input', SearchInput);
  app.component('save-bar', SaveBar);
}
