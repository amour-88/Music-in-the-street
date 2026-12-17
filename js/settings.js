// Hoja de Ajustes. Cada bloque registra su sección con registerSettingsSection.
import { h, openSheet, segmented, applyTheme } from './ui.js';
import { getPrefs, setPrefs } from './db.js';

const sections = [];

// {id, title, order, render: async (container) => void}
export function registerSettingsSection(sec) {
  const i = sections.findIndex((s) => s.id === sec.id);
  if (i >= 0) sections.splice(i, 1);
  sections.push(sec);
}

// Abre Ajustes; si se pasa id, abre esa sección desplegada.
export async function openSettings(openId = null) {
  const list = h('div', { class: 'settings' });
  const sorted = [...sections].sort((a, b) => (a.order ?? 50) - (b.order ?? 50));
  for (const sec of sorted) {
    const body = h('div', { class: 'settings-body' });
    const det = h('details', { class: 'settings-sec', open: sec.id === openId },
      h('summary', {}, sec.title), body);
    let rendered = false;
    const render = async () => { if (rendered) return; rendered = true; await sec.render(body); };
    det.addEventListener('toggle', () => { if (det.open) render(); });
    if (det.open) render();
    list.append(det);
  }
  openSheet({ title: 'Ajustes', body: list, full: true });
}

registerSettingsSection({
  id: 'apariencia', title: 'Apariencia', order: 90,
  async render(el) {
    const prefs = await getPrefs();
    el.append(
      h('p', { class: 'muted' }, 'Modo sol: fondo blanco y letras negras, para leer a pleno sol.'),
      segmented([{ value: 'dark', label: 'Oscuro' }, { value: 'light', label: 'Sol' }], prefs.theme, async (v) => {
        await setPrefs({ theme: v });
        applyTheme(v);
      }),
    );
  },
});
