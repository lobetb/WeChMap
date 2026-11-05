// Small DOM helpers: escaping, bottom sheet, toasts, icons.
import { LOCALE } from './i18n.js';

export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const svg = (body, vb = '0 0 24 24') =>
  `<svg viewBox="${vb}" width="24" height="24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

export const ICONS = {
  locate: svg('<circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>'),
  star: svg('<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  menu: svg('<path d="M4 7h16M4 12h16M4 17h16"/>'),
  close: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
  layers: svg('<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/>'),
  info: svg('<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/>'),
  nav: svg('<path d="M3 11l18-8-8 18-2-8z"/>'),
  trash: svg('<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>'),
  edit: svg('<path d="M4 20h4L19 9l-4-4L4 16z"/>'),
  download: svg('<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>'),
  upload: svg('<path d="M12 20V9M7 14l5-5 5 5M5 4h14"/>'),
  book: svg('<path d="M4 5a2 2 0 012-2h13v16H6a2 2 0 00-2 2z"/><path d="M4 19V5"/>'),
  shield: svg('<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/>'),
  list: svg('<path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/>'),
  refresh: svg('<path d="M20 11a8 8 0 10-2.3 5.7M20 4v7h-7"/>'),
  mushroom: svg(
    '<path d="M3 12a9 7 0 0118 0z" fill="currentColor" stroke="none"/><path d="M9.5 12v5.5a2.5 2.5 0 005 0V12" fill="#fff" stroke="currentColor"/>',
  ),
  target: svg('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/>'),
};

/** Bottom sheet with three snap states: closed, peek (40%), full (90%). */
export class Sheet {
  constructor(el) {
    this.el = el;
    this.body = el.querySelector('.sheet-body');
    this.onClose = null;
    el.querySelector('.sheet-close').addEventListener('click', () => this.close());
    const handle = el.querySelector('.sheet-handle');
    let startY = null;
    let startH = 0;
    const onMove = (e) => {
      if (startY == null) return;
      const y = e.touches ? e.touches[0].clientY : e.clientY;
      const h = Math.max(80, Math.min(window.innerHeight * 0.92, startH + (startY - y)));
      el.style.height = h + 'px';
    };
    const onEnd = () => {
      if (startY == null) return;
      startY = null;
      el.classList.remove('dragging');
      const h = el.getBoundingClientRect().height;
      if (h < window.innerHeight * 0.2) this.close();
      else el.style.height = (h > window.innerHeight * 0.6 ? window.innerHeight * 0.9 : window.innerHeight * 0.45) + 'px';
    };
    const onStart = (e) => {
      startY = e.touches ? e.touches[0].clientY : e.clientY;
      startH = el.getBoundingClientRect().height;
      el.classList.add('dragging');
    };
    handle.addEventListener('touchstart', onStart, { passive: true });
    handle.addEventListener('mousedown', onStart);
    window.addEventListener('touchmove', onMove, { passive: true });
    window.addEventListener('mousemove', onMove);
    window.addEventListener('touchend', onEnd);
    window.addEventListener('mouseup', onEnd);
  }

  open(html, { tall = false, onClose = null } = {}) {
    if (this.onClose) {
      const cb = this.onClose;
      this.onClose = null;
      cb();
    }
    this.body.innerHTML = html;
    this.body.scrollTop = 0;
    this.onClose = onClose;
    this.el.style.height = (tall ? window.innerHeight * 0.9 : window.innerHeight * 0.45) + 'px';
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    return this.body;
  }

  get isOpen() {
    return this.el.classList.contains('open');
  }

  close() {
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (this.onClose) {
      const cb = this.onClose;
      this.onClose = null;
      cb();
    }
  }
}

let toastTimer = null;
export function toast(msg, ms = 2800) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

export function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso + 'T12:00:00');
  return d.toLocaleDateString(LOCALE, { weekday: 'short', day: 'numeric', month: 'short' });
}

export function distanceKm(a, b) {
  const R = 6371;
  const dLat = ((b[0] - a[0]) * Math.PI) / 180;
  const dLon = ((b[1] - a[1]) * Math.PI) / 180;
  const s =
    Math.sin(dLat / 2) ** 2 + Math.cos((a[0] * Math.PI) / 180) * Math.cos((b[0] * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

export function download(filename, text, type = 'application/geo+json') {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
