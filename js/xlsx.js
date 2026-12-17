// Escritor .xlsx propio, sin librerías: ZIP sin compresión (método store) + SpreadsheetML mínimo.
// buildXlsx([{name, rows:[[...]]}]) -> Uint8Array
//
// Celdas admitidas:
//   número           -> número
//   texto            -> texto (cadena inline)
//   true/false       -> booleano
//   null/undefined/'' -> celda vacía
//   {v, t}           -> con formato. t: 'date' | 'time' | 'datetime' (v = ms de Date.now()),
//                       'dur' (v = segundos, se ve h:mm), 'mmss' (v = segundos, se ve m:ss),
//                       'euro' (v = céntimos), 'pct' (v = fracción 0..1), 'dec1', 'dec2'
// La primera fila de cada hoja es la cabecera: negrita y fija al desplazar.

const enc = new TextEncoder();

// ---------- CRC32 y ZIP ----------

let CRC_TABLE = null;
export function crc32(bytes) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c >>> 0;
    }
  }
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function dosDateTime(d = new Date()) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const date = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

// files: [{name, data: Uint8Array | string}] -> Uint8Array (ZIP, método store)
export function zipStore(files, when = new Date()) {
  const { time, date } = dosDateTime(when);
  const entries = files.map((f) => {
    const name = enc.encode(f.name);
    const data = typeof f.data === 'string' ? enc.encode(f.data) : f.data;
    return { name, data, crc: crc32(data) };
  });
  let localSize = 0;
  for (const e of entries) localSize += 30 + e.name.length + e.data.length;
  let centralSize = 0;
  for (const e of entries) centralSize += 46 + e.name.length;
  const out = new Uint8Array(localSize + centralSize + 22);
  const dv = new DataView(out.buffer);
  let o = 0;
  const u16 = (v) => { dv.setUint16(o, v, true); o += 2; };
  const u32 = (v) => { dv.setUint32(o, v >>> 0, true); o += 4; };
  for (const e of entries) {
    e.offset = o;
    u32(0x04034b50); u16(20); u16(0x0800); u16(0); u16(time); u16(date);
    u32(e.crc); u32(e.data.length); u32(e.data.length); u16(e.name.length); u16(0);
    out.set(e.name, o); o += e.name.length;
    out.set(e.data, o); o += e.data.length;
  }
  const cdStart = o;
  for (const e of entries) {
    u32(0x02014b50); u16(20); u16(20); u16(0x0800); u16(0); u16(time); u16(date);
    u32(e.crc); u32(e.data.length); u32(e.data.length); u16(e.name.length);
    u16(0); u16(0); u16(0); u16(0); u32(0); u32(e.offset);
    out.set(e.name, o); o += e.name.length;
  }
  const cdSize = o - cdStart;
  u32(0x06054b50); u16(0); u16(0); u16(entries.length); u16(entries.length);
  u32(cdSize); u32(cdStart); u16(0);
  return out;
}

// ---------- SpreadsheetML ----------

const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

export function xmlEsc(s) {
  return String(s)
    // caracteres que XML 1.0 no admite
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function colName(i) { // 0 -> A
  let s = '';
  i += 1;
  while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); }
  return s;
}

// ms locales -> número de serie de Excel (días desde 1899-12-30, hora local)
export function excelSerial(ms) {
  const off = new Date(ms).getTimezoneOffset() * 60000;
  const secs = Math.round((ms - off) / 1000); // al segundo, sin restos de coma flotante
  return secs / 86400 + 25569;
}

// Estilos (índice en cellXfs)
const ST = { header: 1, date: 2, time: 3, datetime: 4, dur: 5, mmss: 6, euro: 7, pct: 8, dec1: 9, dec2: 10 };
const NUMFMTS = [
  [164, 'dd/mm/yyyy'],
  [165, 'hh:mm'],
  [166, 'dd/mm/yyyy hh:mm'],
  [167, '[h]:mm'],
  [168, '[m]:ss'],
  [169, '#,##0.00" €"'],
  [170, '0.0%'],
  [171, '0.0'],
  [172, '0.00'],
];

function stylesXml() {
  const xf = (numFmtId, fontId = 0) =>
    `<xf numFmtId="${numFmtId}" fontId="${fontId}" fillId="0" borderId="0" xfId="0"${numFmtId ? ' applyNumberFormat="1"' : ''}${fontId ? ' applyFont="1"' : ''}/>`;
  const xfs = [xf(0), xf(0, 1), ...NUMFMTS.map(([id]) => xf(id))];
  return XML_HEAD
    + `<styleSheet xmlns="${NS_MAIN}">`
    + `<numFmts count="${NUMFMTS.length}">${NUMFMTS.map(([id, code]) => `<numFmt numFmtId="${id}" formatCode="${xmlEsc(code)}"/>`).join('')}</numFmts>`
    + '<fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font>'
    + '<font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>'
    + '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
    + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
    + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
    + `<cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs>`
    + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
    + '</styleSheet>';
}

// Convierte un valor de celda en {kind:'n'|'s'|'b', v, s, w (ancho aprox.)} o null
function cellOf(val) {
  if (val == null || val === '') return null;
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return null;
    return { kind: 'n', v: val, s: 0, w: String(Math.round(val * 100) / 100).length };
  }
  if (typeof val === 'boolean') return { kind: 'b', v: val ? 1 : 0, s: 0, w: 5 };
  if (val instanceof Date) return cellOf({ v: val.getTime(), t: 'datetime' });
  if (typeof val === 'object' && 'v' in val) {
    const v = Number(val.v);
    if (val.v == null || val.v === '' || !Number.isFinite(v)) return null;
    switch (val.t) {
      case 'date': return { kind: 'n', v: Math.floor(excelSerial(v)), s: ST.date, w: 10 };
      case 'time': { const sec = Math.round(excelSerial(v) * 86400) % 86400; return { kind: 'n', v: sec / 86400, s: ST.time, w: 5 }; }
      case 'datetime': return { kind: 'n', v: excelSerial(v), s: ST.datetime, w: 16 };
      case 'dur': return { kind: 'n', v: v / 86400, s: ST.dur, w: 6 };
      case 'mmss': return { kind: 'n', v: v / 86400, s: ST.mmss, w: 5 };
      case 'euro': return { kind: 'n', v: Math.round(v) / 100, s: ST.euro, w: 11 };
      case 'pct': return { kind: 'n', v, s: ST.pct, w: 6 };
      case 'dec1': return { kind: 'n', v, s: ST.dec1, w: 6 };
      case 'dec2': return { kind: 'n', v, s: ST.dec2, w: 7 };
      default: return { kind: 'n', v, s: 0, w: String(v).length };
    }
  }
  let str = String(val);
  if (str.length > 32000) str = str.slice(0, 32000);
  const longestLine = Math.max(...str.split('\n').map((l) => l.length));
  return { kind: 's', v: str, s: 0, w: longestLine };
}

function sheetXml(rows) {
  const widths = [];
  let maxCol = 0;
  const rowXml = [];
  rows.forEach((row, ri) => {
    const r = ri + 1;
    const cells = [];
    (row || []).forEach((val, ci) => {
      const c = cellOf(val);
      if (!c) return;
      const ref = colName(ci) + r;
      const s = ri === 0 ? ST.header : c.s;
      const sAttr = s ? ` s="${s}"` : '';
      if (c.kind === 's') cells.push(`<c r="${ref}"${sAttr} t="inlineStr"><is><t xml:space="preserve">${xmlEsc(c.v)}</t></is></c>`);
      else if (c.kind === 'b') cells.push(`<c r="${ref}"${sAttr} t="b"><v>${c.v}</v></c>`);
      else cells.push(`<c r="${ref}"${sAttr}><v>${c.v}</v></c>`);
      widths[ci] = Math.max(widths[ci] || 0, c.w + (ri === 0 ? 1 : 0));
      maxCol = Math.max(maxCol, ci + 1);
    });
    if (cells.length) rowXml.push(`<row r="${r}">${cells.join('')}</row>`);
  });
  const lastRef = maxCol ? colName(maxCol - 1) + Math.max(1, rows.length) : 'A1';
  const dim = `<dimension ref="${maxCol ? 'A1:' + lastRef : 'A1'}"/>`;
  const frozen = rows.length > 1
    ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews>'
    : '<sheetViews><sheetView workbookViewId="0"/></sheetViews>';
  let cols = '';
  if (maxCol) {
    const parts = [];
    for (let i = 0; i < maxCol; i++) {
      const w = Math.min(60, Math.max(6, (widths[i] || 6) + 2));
      parts.push(`<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`);
    }
    cols = `<cols>${parts.join('')}</cols>`;
  }
  return XML_HEAD
    + `<worksheet xmlns="${NS_MAIN}" xmlns:r="${NS_REL}">`
    + dim + frozen + '<sheetFormatPr defaultRowHeight="15"/>' + cols
    + `<sheetData>${rowXml.join('')}</sheetData>`
    + '<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>'
    + '</worksheet>';
}

// Nombre de hoja válido (máx. 31, sin []:*?/\, único)
function sheetNames(sheets) {
  const used = new Set();
  return sheets.map((s, i) => {
    let base = String(s.name || 'Hoja' + (i + 1)).replace(/[[\]:*?/\\]/g, ' ').replace(/^'+|'+$/g, '').trim() || 'Hoja' + (i + 1);
    base = base.slice(0, 31);
    let name = base; let n = 2;
    while (used.has(name.toLowerCase())) { const suf = ' (' + n++ + ')'; name = base.slice(0, 31 - suf.length) + suf; }
    used.add(name.toLowerCase());
    return name;
  });
}

export function buildXlsx(sheets) {
  if (!sheets || !sheets.length) sheets = [{ name: 'Hoja1', rows: [] }];
  const names = sheetNames(sheets);
  const n = sheets.length;
  const contentTypes = XML_HEAD
    + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
    + sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')
    + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
    + '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
    + '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>'
    + '</Types>';
  const rootRels = XML_HEAD
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + `<Relationship Id="rId1" Type="${NS_REL}/officeDocument" Target="xl/workbook.xml"/>`
    + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>'
    + `<Relationship Id="rId3" Type="${NS_REL}/extended-properties" Target="docProps/app.xml"/>`
    + '</Relationships>';
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const core = XML_HEAD
    + '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
    + '<dc:creator>Calle</dc:creator>'
    + `<dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created>`
    + `<dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified>`
    + '</cp:coreProperties>';
  const app = XML_HEAD
    + '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Calle</Application></Properties>';
  const workbook = XML_HEAD
    + `<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_REL}">`
    + '<bookViews><workbookView/></bookViews><sheets>'
    + names.map((nm, i) => `<sheet name="${xmlEsc(nm)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')
    + '</sheets></workbook>';
  const wbRels = XML_HEAD
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${NS_REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')
    + `<Relationship Id="rId${n + 1}" Type="${NS_REL}/styles" Target="styles.xml"/>`
    + '</Relationships>';
  const files = [
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rootRels },
    { name: 'docProps/core.xml', data: core },
    { name: 'docProps/app.xml', data: app },
    { name: 'xl/workbook.xml', data: workbook },
    { name: 'xl/_rels/workbook.xml.rels', data: wbRels },
    { name: 'xl/styles.xml', data: stylesXml() },
    ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXml(s.rows || []) })),
  ];
  return zipStore(files);
}

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
