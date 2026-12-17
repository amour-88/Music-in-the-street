// Notas: texto libre y etiquetas rápidas de un toque (prefs.tags).
import { getPrefs, setPrefs, getOpenSession, getAll } from './db.js';
import { h, clear, promptText, confirmDialog, haptic } from './ui.js';
import { registerSettingsSection } from './settings.js';

// Chips de etiquetas. selected: Set. Al tocar, cambia el Set y llama a onChange.
export function tagChips(tags, selected, onChange) {
  const el = h('div', { class: 'chips note-tags' });
  const all = [...tags, ...[...selected].filter((t) => !tags.includes(t))];
  for (const t of all) {
    const b = h('button', {
      class: 'chip' + (selected.has(t) ? ' on' : ''),
      'aria-pressed': selected.has(t) ? 'true' : 'false',
      onclick: () => {
        haptic(20);
        if (selected.has(t)) selected.delete(t); else selected.add(t);
        b.classList.toggle('on', selected.has(t));
        b.setAttribute('aria-pressed', selected.has(t) ? 'true' : 'false');
        onChange?.(selected);
      },
    }, t);
    el.append(b);
  }
  return el;
}

// Sesión a la que se une una nota nueva: la abierta, o la última de hoy si acaba de cerrarse.
export async function sessionForNewNote(now = Date.now()) {
  const open = await getOpenSession();
  if (open) return open.id;
  const prefs = await getPrefs();
  const recent = (await getAll('sessions'))
    .filter((s) => s.endedAt && now - s.endedAt < prefs.autoCloseMin * 60000)
    .sort((a, b) => b.endedAt - a.endedAt)[0];
  return recent ? recent.id : null;
}

registerSettingsSection({
  id: 'notas', title: 'Notas', order: 40,
  async render(el) {
    const draw = async () => {
      const prefs = await getPrefs();
      const tags = [...prefs.tags];
      clear(el);
      el.append(h('p', { class: 'muted small' }, 'Etiquetas rápidas para las notas. Un toque y listo.'));
      const save = async (next) => { await setPrefs({ tags: next }); draw(); };
      tags.forEach((t, i) => {
        el.append(h('div', { class: 'set-row' },
          h('span', { class: 'grow' }, t),
          h('button', { class: 'btn btn-sm', 'aria-label': 'Subir', disabled: i === 0, onclick: () => { const n = [...tags]; [n[i - 1], n[i]] = [n[i], n[i - 1]]; save(n); } }, '↑'),
          h('button', {
            class: 'btn btn-sm', onclick: async () => {
              const v = await promptText('Renombrar etiqueta', { value: t });
              if (v && !tags.includes(v)) { const n = [...tags]; n[i] = v; save(n); }
            },
          }, 'Renombrar'),
          h('button', {
            class: 'btn btn-sm btn-danger', 'aria-label': 'Quitar ' + t, onclick: async () => {
              if (await confirmDialog('¿Quitar la etiqueta "' + t + '"? Las notas que ya la tienen la conservan.', { okText: 'Quitar', danger: true })) {
                save(tags.filter((x) => x !== t));
              }
            },
          }, '✕')));
      });
      el.append(h('button', {
        class: 'btn btn-block', style: { marginTop: '10px' }, onclick: async () => {
          const v = await promptText('Nueva etiqueta', { placeholder: 'por ejemplo: mercadillo' });
          if (v && !tags.includes(v)) save([...tags, v]);
        },
      }, '+ Añadir etiqueta'));
    };
    await draw();
  },
});
