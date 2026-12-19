// Iconos propios de moneda y billete (una mano que da), en SVG de trazo, del color del texto.
// moneyIcon('coin'|'bill') -> <svg>;  cbNodes(coins, bills) -> nodos "5 [moneda] · 1 [billete]" para h().

const NS = 'http://www.w3.org/2000/svg';

const HAND = [
  ['path', { d: 'M2 14.5h3l5.6-2c1-.4 2.1.1 2.5 1 .4 1-.1 2-1.1 2.4L9 16.8' }],
  ['path', { d: 'M5 21h7.6l7.3-4.6c.9-.6 1.2-1.7.6-2.6-.6-.9-1.7-1.1-2.6-.6L13.8 16' }],
  ['path', { d: 'M2 13v9' }],
];
const SHAPES = {
  coin: [['circle', { cx: 15, cy: 6, r: 3 }], ...HAND],
  bill: [['rect', { x: 9, y: 2.5, width: 12, height: 7.5, rx: 1.5 }], ['circle', { cx: 15, cy: 6.25, r: 1.5 }], ...HAND],
};

export function moneyIcon(kind, cls = '') {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'ico-money ico-' + kind + (cls ? ' ' + cls : ''));
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  for (const [tag, attrs] of SHAPES[kind] || []) {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    svg.append(el);
  }
  return svg;
}

// "5 [moneda] · 1 [billete]" con texto oculto para lectores de pantalla.
export function cbNodes(coins, bills, sep = ' · ') {
  const item = (n, kind, one, many) => {
    const el = document.createElement('span');
    el.className = 'cb-item';
    const sr = document.createElement('span');
    sr.className = 'sr-only';
    sr.textContent = n === 1 ? one : many;
    el.append(String(n || 0), moneyIcon(kind), sr);
    return el;
  };
  return [item(coins, 'coin', ' moneda', ' monedas'), sep, item(bills, 'bill', ' billete', ' billetes')];
}

// Texto plano para avisos: "5 monedas · 1 billete".
export function cbText(coins, bills) {
  return (coins || 0) + (coins === 1 ? ' moneda' : ' monedas') + ' · ' + (bills || 0) + (bills === 1 ? ' billete' : ' billetes');
}
