// Sitios en tres niveles: ciudad > calle o zona > punto exacto.
import { getAll, get, put, del, getKV, setKV, getOpenSession } from './db.js';
import { placePath } from './model.js';
import { h, clear, openSheet, toast, confirmDialog, promptText, toggle, haptic } from './ui.js';
import { registerSettingsSection } from './settings.js';
import { nearestPlace, repointPlace } from './session.js';

const LEVEL_NAME = { 1: 'ciudad', 2: 'calle o zona', 3: 'punto' };

export async function getPlacesMap() {
  return new Map((await getAll('places')).map((p) => [p.id, p]));
}

export async function getCurrentPlaceId() {
  return getKV('currentPlaceId', null);
}

// Elige el sitio de ahora. Lo apunta en la sesión abierta si no tenía, y en el pase en marcha.
export async function setCurrentPlaceId(id) {
  await setKV('currentPlaceId', id || null);
  if (!id) return;
  const p = await get('places', id);
  if (p) await put('places', { ...p, uses: (p.uses || 0) + 1, lastUsedAt: Date.now() });
  const open = await getOpenSession();
  if (open && !open.placeId) await put('sessions', { ...open, placeId: id });
  const a = await getKV('activePass', null);
  if (a && a.placeId !== id) {
    a.placeId = id;
    await setKV('activePass', a);
  }
}

export function shortName(placeId, map) {
  const p = map.get(placeId);
  return p ? p.name : '';
}

export function fullPath(placeId, map) {
  return placePath(placeId, map);
}

function getPosition(timeout = 10000) {
  return new Promise((resolve) => {
    if (!('geolocation' in navigator)) { resolve(null); return; }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout, maximumAge: 60000 },
    );
  });
}

// Al empezar sesión: si hay sitios con GPS y uno está a menos de 300 m, lo propone.
export async function suggestNearbyPlace() {
  const places = (await getAll('places')).filter((p) => p.lat != null && p.lng != null);
  if (!places.length) return;
  const pos = await getPosition(8000);
  if (!pos) return;
  const near = nearestPlace(places, pos.lat, pos.lng, 300);
  if (!near) return;
  if ((await getCurrentPlaceId()) === near.place.id) return;
  const map = await getPlacesMap();
  toast('Estás cerca de ' + placePath(near.place.id, map), {
    action: 'Usar',
    ms: 9000,
    onAction: async () => { await setCurrentPlaceId(near.place.id); toast('Sitio: ' + near.place.name); },
  });
}

// Crea un sitio. GPS opcional (se rellena cuando llega la posición).
async function createPlace(name, parentId, level, withGps) {
  const p = await put('places', { name, parentId: parentId || null, level, lat: null, lng: null, uses: 0, lastUsedAt: 0 });
  if (withGps) {
    getPosition(15000).then(async (pos) => {
      if (!pos) { toast('No se pudo guardar la ubicación GPS'); return; }
      const cur = await get('places', p.id);
      if (cur) await put('places', { ...cur, lat: pos.lat, lng: pos.lng });
      toast('Ubicación guardada');
    });
  }
  return p;
}

function addPlaceSheet(level, parent) {
  return new Promise((resolve) => {
    let done = false;
    let gps = level >= 2;
    const input = h('input', { class: 'input', type: 'text', placeholder: level === 1 ? 'Oviedo' : level === 2 ? 'Calle Pelayo' : 'junto a la jirafa' });
    const ok = async () => {
      const name = input.value.trim();
      if (!name) { input.focus(); return; }
      done = true; s.close();
      resolve(await createPlace(name, parent?.id, level, gps));
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') ok(); });
    const body = h('div', {},
      parent ? h('p', { class: 'muted' }, 'Dentro de ' + parent.name) : null,
      input,
      level >= 2 ? toggle(gps, (v) => { gps = v; }, 'Guardar mi ubicación GPS de aquí') : null);
    const s = openSheet({
      title: 'Añadir ' + LEVEL_NAME[level],
      body,
      actions: [
        h('button', { class: 'btn', onclick: () => { done = true; s.close(); resolve(null); } }, 'Cancelar'),
        h('button', { class: 'btn btn-primary', onclick: ok }, 'Añadir'),
      ],
      onClose: () => { if (!done) resolve(null); },
    });
    setTimeout(() => input.focus(), 250);
  });
}

// Selector de sitio: más usados arriba, navegación por niveles, añadir en el nivel que toque.
// onPick(placeId|null). Devuelve la hoja.
export function openPlacePicker({ onPick, title = 'Sitio', allowNone = false } = {}) {
  let path = []; // pila de sitios abiertos (ciudad, calle)
  let sheet;
  const body = h('div', { class: 'place-picker' });

  const pick = (id) => { haptic(25); sheet.close(); onPick?.(id); };

  const render = async () => {
    const all = await getAll('places');
    const map = new Map(all.map((p) => [p.id, p]));
    const cur = await getCurrentPlaceId();
    path = path.filter((p) => map.has(p.id)).map((p) => map.get(p.id));
    const parent = path[path.length - 1] || null;
    const level = parent ? parent.level + 1 : 1;
    clear(body);

    if (parent) {
      body.append(h('button', { class: 'btn btn-ghost btn-block place-back', onclick: () => { path.pop(); render(); } },
        '‹ ' + (path.length > 1 ? path[path.length - 2].name : 'Todos los sitios')));
      body.append(h('div', { class: 'place-crumb' }, placePath(parent.id, map)));
    } else {
      const used = all.filter((p) => p.level >= 2 && (p.uses || 0) > 0)
        .sort((a, b) => (b.uses || 0) - (a.uses || 0) || (b.lastUsedAt || 0) - (a.lastUsedAt || 0)).slice(0, 5);
      if (used.length) {
        body.append(h('div', { class: 'section-title' }, 'Los que más uso'));
        for (const p of used) {
          body.append(h('button', {
            class: 'place-row' + (p.id === cur ? ' on' : ''), onclick: () => pick(p.id),
            'aria-label': (p.id === cur ? 'Sitio actual: ' : 'Elegir ') + placePath(p.id, map),
          },
            h('span', { class: 'place-name' }, p.name),
            h('span', { class: 'place-sub muted' }, placePath(p.id, map))));
        }
        body.append(h('div', { class: 'section-title' }, 'Todos'));
      }
    }

    const kids = all.filter((p) => (p.parentId || null) === (parent ? parent.id : null))
      .sort((a, b) => a.name.localeCompare(b.name, 'es'));
    if (!kids.length) {
      body.append(h('p', { class: 'empty' }, parent ? 'Aún no hay nada dentro de ' + parent.name + '.' : 'Aún no tienes sitios. Empieza por la ciudad.'));
    }
    for (const p of kids) {
      const nKids = all.filter((c) => c.parentId === p.id).length;
      const enter = () => { path.push(p); render(); };
      const row = h('div', { class: 'place-item' });
      if (p.level === 1) {
        row.append(h('button', { class: 'place-row grow', onclick: enter, 'aria-label': 'Abrir ' + p.name + (nKids ? ' (' + nKids + (nKids === 1 ? ' calle o zona)' : ' calles o zonas)') : ', vacía') },
          h('span', { class: 'place-name' }, p.name),
          h('span', { class: 'place-sub muted' }, nKids ? nKids + (nKids === 1 ? ' calle o zona' : ' calles o zonas') : 'vacía'),
          h('span', { class: 'place-go' }, '›')));
      } else {
        row.append(h('button', { class: 'place-row grow' + (p.id === cur ? ' on' : ''), onclick: () => pick(p.id) },
          h('span', { class: 'place-name' }, (p.id === cur ? '✓ ' : '') + p.name),
          p.lat != null ? h('span', { class: 'place-sub muted' }, '📡 con GPS') : null));
        if (p.level === 2) {
          row.append(h('button', { class: 'btn place-enter', 'aria-label': 'Puntos de ' + p.name, onclick: enter },
            nKids ? nKids + ' ›' : '+ ›'));
        }
      }
      body.append(row);
    }

    body.append(h('button', {
      class: 'btn btn-block place-add',
      onclick: async () => {
        const p = await addPlaceSheet(level, parent);
        if (!p) return;
        if (p.level === 1) { path.push(p); render(); } else pick(p.id);
      },
    }, '+ Añadir ' + LEVEL_NAME[level] + (parent ? ' en ' + parent.name : '')));

    if (allowNone && !parent) {
      body.append(h('button', { class: 'btn btn-ghost btn-block', onclick: () => pick(null) }, 'Sin sitio'));
    }
  };

  sheet = openSheet({ title, body, full: true });
  render();
  return sheet;
}

// Elige un sitio de la lista (para fusionar).
function chooseFrom(title, list, map) {
  return new Promise((resolve) => {
    let done = false;
    const body = h('div', {});
    if (!list.length) body.append(h('p', { class: 'empty' }, 'No hay otro sitio del mismo nivel.'));
    for (const p of list) {
      body.append(h('button', { class: 'place-row', onclick: () => { done = true; s.close(); resolve(p); } },
        h('span', { class: 'place-name' }, p.name), h('span', { class: 'place-sub muted' }, placePath(p.id, map))));
    }
    const s = openSheet({ title, body, full: true, onClose: () => { if (!done) resolve(null); } });
  });
}

function descendants(id, all) {
  const out = [];
  const walk = (pid) => { for (const c of all.filter((x) => x.parentId === pid)) { out.push(c); walk(c.id); } };
  walk(id);
  return out;
}

async function mergePlace(src, dst) {
  const all = await getAll('places');
  // Los de dentro pasan al otro; si ya hay uno con el mismo nombre, se fusionan también.
  for (const c of all.filter((x) => x.parentId === src.id)) {
    const twin = all.find((x) => x.parentId === dst.id && x.name.toLowerCase() === c.name.toLowerCase());
    if (twin) await mergePlace(c, twin);
    else await put('places', { ...c, parentId: dst.id });
  }
  await repointPlace([src.id], dst.id);
  const fresh = await get('places', dst.id);
  await put('places', {
    ...fresh, uses: (fresh.uses || 0) + (src.uses || 0), lastUsedAt: Math.max(fresh.lastUsedAt || 0, src.lastUsedAt || 0),
    lat: fresh.lat ?? src.lat ?? null, lng: fresh.lng ?? src.lng ?? null,
  });
  if ((await getCurrentPlaceId()) === src.id) await setKV('currentPlaceId', dst.id);
  await del('places', src.id);
}

registerSettingsSection({
  id: 'sitios', title: 'Sitios', order: 60,
  async render(el) {
    const draw = async () => {
      const all = await getAll('places');
      const map = new Map(all.map((p) => [p.id, p]));
      clear(el);
      el.append(h('p', { class: 'muted small' }, 'Ciudad › calle o zona › punto. Para añadir, usa el botón de sitio en Tocar.'));
      if (!all.length) { el.append(h('p', { class: 'empty' }, 'Aún no tienes sitios.')); return; }
      const byName = (a, b) => a.name.localeCompare(b.name, 'es');
      const rows = [];
      const walk = (pid) => { for (const p of all.filter((x) => (x.parentId || null) === pid).sort(byName)) { rows.push(p); walk(p.id); } };
      walk(null);
      for (const p of rows) {
        el.append(h('div', { class: 'set-place lvl' + p.level },
          h('div', { class: 'set-place-name' }, p.name, p.lat != null ? ' 📡' : '', h('span', { class: 'muted small' }, ' · ' + LEVEL_NAME[p.level])),
          h('div', { class: 'set-place-actions' },
            h('button', {
              class: 'btn btn-sm', onclick: async () => {
                const name = await promptText('Renombrar', { value: p.name });
                // Se relee: el GPS de un sitio nuevo puede haber llegado después de dibujar la lista.
                const cur = name ? await get('places', p.id) : null;
                if (cur) { await put('places', { ...cur, name }); draw(); }
              },
            }, 'Renombrar'),
            h('button', {
              class: 'btn btn-sm', onclick: async () => {
                const desc = new Set(descendants(p.id, all).map((d) => d.id));
                const options = all.filter((x) => x.level === p.level && x.id !== p.id && !desc.has(x.id)).sort(byName);
                const dst = await chooseFrom('Fusionar "' + p.name + '" con…', options, map);
                if (!dst) return;
                const ok = await confirmDialog('"' + p.name + '" desaparece y sus pases, notas y sesiones pasan a "' + placePath(dst.id, map) + '".', { okText: 'Fusionar' });
                if (!ok) return;
                await mergePlace(p, dst);
                toast('Fusionados');
                draw();
              },
            }, 'Fusionar'),
            h('button', {
              class: 'btn btn-sm btn-danger', onclick: async () => {
                const desc = descendants(p.id, all);
                const msg = 'Se borra "' + p.name + '"' + (desc.length ? ' y los ' + desc.length + ' sitios de dentro' : '') +
                  '. Los pases, notas y sesiones de ahí se quedan sin sitio.';
                if (!await confirmDialog(msg, { okText: 'Borrar', danger: true })) return;
                const ids = [p.id, ...desc.map((d) => d.id)];
                await repointPlace(ids, null);
                if (ids.includes(await getCurrentPlaceId())) await setKV('currentPlaceId', null);
                for (const id of ids) await del('places', id);
                toast('Sitio borrado');
                draw();
              },
            }, 'Borrar'))));
      }
    };
    await draw();
  },
});

