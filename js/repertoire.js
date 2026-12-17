// Ajustes: Repertorio (canciones y versiones de acompañamiento) y Pases y sesiones.
import { getSongs, put, putMany, uid, getPrefs, setPrefs } from './db.js';
import { activeVersion } from './model.js';
import { h, clear, openSheet, toast, confirmDialog, promptText, fmtMMSS, parseMMSS, toggle, stepper } from './ui.js';
import { registerSettingsSection } from './settings.js';

// Pide nombre y duración. Devuelve {name, durationSec} o null.
function nameAndDuration(title, { name = '', dur = '', namePh = '', showName = true } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const nameIn = h('input', { class: 'input', type: 'text', value: name, placeholder: namePh });
    const durIn = h('input', { class: 'input', type: 'text', inputmode: 'decimal', value: dur, placeholder: '3:18' });
    const err = h('p', { class: 'muted small' }, 'Duración del acompañamiento en minutos:segundos, por ejemplo 3:18.');
    const ok = () => {
      const n = nameIn.value.trim();
      const d = parseMMSS(durIn.value);
      if (showName && !n) { nameIn.focus(); return; }
      if (d == null || d <= 0) { err.textContent = 'Escribe la duración así: 3:18'; err.classList.add('error'); durIn.focus(); return; }
      done = true; s.close(); resolve({ name: n, durationSec: d });
    };
    const s = openSheet({
      title,
      body: h('div', {},
        showName ? h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Nombre'), nameIn) : null,
        h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Duración (m:ss)'), durIn), err),
      actions: [
        h('button', { class: 'btn', onclick: () => { done = true; s.close(); resolve(null); } }, 'Cancelar'),
        h('button', { class: 'btn btn-primary', onclick: ok }, 'Guardar'),
      ],
      onClose: () => { if (!done) resolve(null); },
    });
    setTimeout(() => (showName ? nameIn : durIn).focus(), 250);
  });
}

async function setOpener(song, on) {
  const all = await getSongs({ includeArchived: true });
  const changed = all.filter((s) => s.id !== song.id && s.isOpener && on).map((s) => ({ ...s, isOpener: false }));
  changed.push({ ...song, isOpener: on });
  await putMany('songs', changed);
}

// Hoja de una canción: nombre, versiones, marcas, quitar.
async function openSongSheet(songId, onDone) {
  let sheet;
  const body = h('div', { class: 'editor' });
  const draw = async () => {
    const song = (await getSongs({ includeArchived: true })).find((s) => s.id === songId);
    if (!song) { sheet.close(); return; }
    clear(body);
    body.append(
      h('div', { class: 'row' },
        h('div', { class: 'grow song-sheet-name' }, song.name),
        h('button', {
          class: 'btn btn-sm', onclick: async () => {
            const n = await promptText('Renombrar', { value: song.name });
            if (n) { await put('songs', { ...song, name: n }); draw(); }
          },
        }, 'Renombrar')),
      h('div', { class: 'section-title' }, 'Versiones de acompañamiento'),
    );
    for (const v of song.versions) {
      const isActive = v.id === song.activeVersionId;
      body.append(h('div', { class: 'set-row version-row' + (isActive ? ' on' : '') },
        h('button', {
          class: 'version-pick grow', 'aria-pressed': isActive ? 'true' : 'false',
          onclick: async () => { await put('songs', { ...song, activeVersionId: v.id }); toast('Ahora usas "' + v.name + '"'); draw(); },
        }, h('span', { class: 'version-radio' }, isActive ? '●' : '○'), ' ', v.name, ' · ', h('b', { class: 'num' }, fmtMMSS(v.durationSec))),
        h('button', {
          class: 'btn btn-sm', onclick: async () => {
            const r = await nameAndDuration('Editar versión', { name: v.name, dur: fmtMMSS(v.durationSec) });
            if (!r) return;
            await put('songs', { ...song, versions: song.versions.map((x) => (x.id === v.id ? { ...x, ...r } : x)) });
            draw();
          },
        }, 'Editar'),
        song.versions.length > 1 ? h('button', {
          class: 'btn btn-sm btn-danger', 'aria-label': 'Borrar versión ' + v.name, onclick: async () => {
            if (!await confirmDialog('¿Borrar la versión "' + v.name + '"? Los pases ya tocados la conservan.', { okText: 'Borrar', danger: true })) return;
            const versions = song.versions.filter((x) => x.id !== v.id);
            await put('songs', { ...song, versions, activeVersionId: isActive ? versions[0].id : song.activeVersionId });
            draw();
          },
        }, '✕') : null));
    }
    body.append(
      h('button', {
        class: 'btn btn-block', onclick: async () => {
          const r = await nameAndDuration('Nueva versión', { namePh: 'piano' });
          if (!r) return;
          const v = { id: uid(), ...r };
          const use = await confirmDialog('¿Usar "' + v.name + '" a partir de ahora?', { okText: 'Sí, usarla', cancelText: 'No' });
          await put('songs', { ...song, versions: [...song.versions, v], activeVersionId: use ? v.id : song.activeVersionId });
          draw();
        },
      }, '+ Añadir versión'),
      h('div', { class: 'section-title' }, 'Marcas'),
      toggle(song.isOpener, async (on) => { await setOpener(song, on); draw(); }, 'Canción de apertura'),
      toggle(song.isCloser, async (on) => { await put('songs', { ...song, isCloser: on }); draw(); }, 'Para el final'),
      h('div', { style: { height: '18px' } }),
      h('button', {
        class: 'btn btn-block btn-danger', onclick: async () => {
          if (!await confirmDialog('¿Quitar "' + song.name + '" del repertorio? Sus pases se conservan y puedes recuperarla.', { okText: 'Quitar', danger: true })) return;
          await put('songs', { ...song, archived: true });
          sheet.close();
        },
      }, 'Quitar del repertorio'),
    );
  };
  sheet = openSheet({ title: 'Canción', body, full: true, onClose: onDone });
  await draw();
}

registerSettingsSection({
  id: 'repertorio', title: 'Repertorio', order: 10,
  async render(el) {
    const draw = async () => {
      const all = await getSongs({ includeArchived: true });
      const songs = all.filter((s) => !s.archived).sort((a, b) => a.order - b.order);
      const archived = all.filter((s) => s.archived);
      clear(el);
      const move = async (i, d) => {
        const list = [...songs];
        const j = i + d;
        if (j < 0 || j >= list.length) return;
        [list[i], list[j]] = [list[j], list[i]];
        await putMany('songs', list.map((s, k) => ({ ...s, order: k })));
        draw();
      };
      songs.forEach((s, i) => {
        const v = activeVersion(s);
        el.append(h('div', { class: 'set-row rep-row' },
          h('button', { class: 'rep-main grow', onclick: () => openSongSheet(s.id, draw) },
            h('span', { class: 'rep-name' }, s.name),
            h('span', { class: 'rep-sub muted' },
              (v ? v.name + ' ' + fmtMMSS(v.durationSec) : '–') +
              (s.versions.length > 1 ? ' · ' + s.versions.length + ' versiones' : '') +
              (s.isOpener ? ' · apertura' : '') + (s.isCloser ? ' · para el final' : ''))),
          h('button', { class: 'btn btn-sm rep-mv', 'aria-label': 'Subir ' + s.name, disabled: i === 0, onclick: () => move(i, -1) }, '↑'),
          h('button', { class: 'btn btn-sm rep-mv', 'aria-label': 'Bajar ' + s.name, disabled: i === songs.length - 1, onclick: () => move(i, 1) }, '↓')));
      });
      el.append(h('button', {
        class: 'btn btn-block btn-primary', style: { marginTop: '10px' }, onclick: async () => {
          const r = await nameAndDuration('Nueva canción', { namePh: 'Nombre de la canción' });
          if (!r) return;
          const vId = uid();
          const maxOrder = all.reduce((m, x) => Math.max(m, x.order ?? 0), -1);
          await put('songs', {
            name: r.name, order: maxOrder + 1, versions: [{ id: vId, name: 'original', durationSec: r.durationSec }],
            activeVersionId: vId, isOpener: false, isCloser: false, archived: false,
          });
          draw();
        },
      }, '+ Añadir canción'));
      if (archived.length) {
        el.append(h('div', { class: 'section-title' }, 'Quitadas'));
        for (const s of archived) {
          el.append(h('div', { class: 'set-row' }, h('span', { class: 'grow muted' }, s.name),
            h('button', {
              class: 'btn btn-sm', onclick: async () => {
                const maxOrder = all.reduce((m, x) => Math.max(m, x.order ?? 0), -1);
                await put('songs', { ...s, archived: false, order: maxOrder + 1 });
                draw();
              },
            }, 'Recuperar')));
        }
      }
    };
    await draw();
  },
});

// ---------------------------------------------------------------------

function timeInput(value, onChange) {
  const i = h('input', { class: 'input', type: 'time', value });
  i.addEventListener('change', () => { if (i.value) onChange(i.value); });
  return i;
}

registerSettingsSection({
  id: 'pases', title: 'Pases y sesiones', order: 20,
  async render(el) {
    const draw = async () => {
      const prefs = await getPrefs();
      clear(el);
      const row = (label, control, help) => h('div', { class: 'set-field' },
        h('div', { class: 'grow' }, h('div', {}, label), help ? h('div', { class: 'muted small' }, help) : null), control);
      el.append(
        row('Margen al final de cada pase (s)', stepper(prefs.marginSec, (n) => setPrefs({ marginSec: n }), { label: 'segundos' }), 'Se suma a la duración del acompañamiento.'),
        row('Cierre automático (min sin pases)', stepper(prefs.autoCloseMin, (n) => setPrefs({ autoCloseMin: Math.max(5, n) }), { min: 5, label: 'minutos' }), 'Si se te olvida terminar la sesión.'),
        h('div', { class: 'section-title' }, 'Franjas'),
        row('La mañana acaba a las', timeInput(prefs.morningEnd, (v) => setPrefs({ morningEnd: v }))),
        row('La tarde acaba a las', timeInput(prefs.afternoonEnd, (v) => setPrefs({ afternoonEnd: v })), 'Después es noche.'),
        h('div', { class: 'section-title' }, 'Horarios habituales'),
      );
      const slots = prefs.usualSlots.map((s) => ({ ...s }));
      const saveSlots = (next) => setPrefs({ usualSlots: next });
      slots.forEach((s, i) => {
        const nameIn = h('input', { class: 'input', type: 'text', value: s.name });
        nameIn.addEventListener('change', () => { slots[i].name = nameIn.value.trim() || s.name; saveSlots(slots); });
        el.append(h('div', { class: 'slot-row' },
          nameIn,
          timeInput(s.from, (v) => { slots[i].from = v; saveSlots(slots); }),
          timeInput(s.to, (v) => { slots[i].to = v; saveSlots(slots); }),
          h('button', {
            class: 'btn btn-sm btn-danger', 'aria-label': 'Quitar horario ' + s.name,
            onclick: async () => { await saveSlots(slots.filter((_, k) => k !== i)); draw(); },
          }, '✕')));
      });
      el.append(
        h('button', {
          class: 'btn btn-block', onclick: async () => {
            await saveSlots([...slots, { name: 'Noche', from: '21:00', to: '22:00' }]);
            draw();
          },
        }, '+ Añadir horario'),
        h('div', { class: 'section-title' }, 'Lista de canciones'),
        toggle(prefs.sortLeastRecent, (v) => setPrefs({ sortLeastRecent: v }), 'Poner arriba lo que llevo más sin tocar'),
      );
    };
    await draw();
  },
});
