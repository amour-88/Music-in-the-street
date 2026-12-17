// Prueba del escritor .xlsx: genera un archivo y lo valida con herramientas externas si están
// (python3 zipfile + XML, openpyxl, unzip -t, xmllint, LibreOffice en modo sin pantalla).
// Ejecutar: node app/test/xlsx.test.mjs [carpeta de salida]
import { writeFileSync, mkdirSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { buildXlsx, crc32, colName, excelSerial, zipStore } from '../js/xlsx.js';
import { buildExcelSheets } from '../js/export.js';

let fails = 0; let checks = 0;
function ok(cond, msg) { checks++; if (!cond) { fails++; console.log('FALLO: ' + msg); } }
const has = (cmd) => { try { execFileSync('which', [cmd], { stdio: 'ignore' }); return true; } catch { return false; } };

const OUT = process.argv[2] || process.env.XLSX_OUT || '/tmp/claude-1000/s/153116544192/scratchpad/xlsx-test';
mkdirSync(OUT, { recursive: true });

// Piezas sueltas
ok(crc32(new TextEncoder().encode('123456789')) === 0xCBF43926, 'CRC32 de referencia');
ok(colName(0) === 'A' && colName(25) === 'Z' && colName(26) === 'AA' && colName(701) === 'ZZ' && colName(702) === 'AAA', 'nombres de columna');
ok(Math.abs(excelSerial(new Date(2026, 11, 17, 12, 0).getTime()) - 46373.5) < 1e-9, 'fecha a número de serie de Excel');

// Libro de prueba con datos de la app y casos raros
const T = (d, h, m = 0) => new Date(2026, 11, d, h, m).getTime();
const data = {
  songs: [{ id: 'a', name: 'Concierto de Aranjuez', order: 0 }],
  places: [{ id: 'ov', name: 'Oviedo', parentId: null }, { id: 'pel', name: 'Calle Pelayo', parentId: 'ov' }],
  sessions: [{ id: 'S1', startedAt: T(17, 12), endedAt: T(17, 13, 30), slot: 'mañana', placeId: 'pel' }],
  passes: [
    { id: 'p1', sessionId: 'S1', songId: 'a', songName: 'Concierto de Aranjuez', versionId: 'v', versionName: 'original', durationSec: 198, startedAt: T(17, 12, 1), endedAt: T(17, 12, 5), coins: 5, bills: 1, origin: 'auto', position: 1, prevSongName: null, placeId: 'pel', note: 'Nota con <etiquetas> & "comillas" y ñ, €, 🎺' },
    { id: 'p2', sessionId: 'S1', songId: 'a', songName: "Can't Help Falling in Love", versionId: 'v', versionName: 'piano', durationSec: 212, startedAt: T(17, 12, 6), endedAt: T(17, 12, 10), coins: 0, bills: 0, origin: 'request', position: 2, prevSongName: 'Concierto de Aranjuez', placeId: 'pel', note: 'línea 1\nlínea 2\u0007' },
  ],
  notes: [{ id: 'n1', at: T(17, 12, 30), sessionId: 'S1', placeId: 'pel', text: 'llovió', tags: ['lluvia', 'frío'] }],
  counts: [{ id: 'c1', date: '2026-12-17', sessionId: 'S1', units: { 5000: 0, 2000: 1, 1000: 0, 500: 1, 200: 3, 100: 4, 50: 2, 20: 1, 10: 0, 5: 0, 2: 1, 1: 3 }, createdAt: T(17, 20) }],
};
const sheets = buildExcelSheets(data, { now: T(17, 20) });
sheets.push({ name: 'Raro: [a/b]*?', rows: [['Texto', 'Número', 'Booleano', 'Vacío', 'Euro', '%'], ['x'.repeat(40), 3.14159, true, null, { v: 12345, t: 'euro' }, { v: 0.25, t: 'pct' }], [], [-1, 1e10, 0]] });
sheets.push({ name: 'Vacía', rows: [] });
const bytes = buildXlsx(sheets);
const file = join(OUT, 'calle-prueba.xlsx');
writeFileSync(file, bytes);
ok(bytes[0] === 0x50 && bytes[1] === 0x4b, 'empieza por PK');
console.log('Generado: ' + file + ' (' + bytes.length + ' bytes)');

// ZIP mínimo
const z = zipStore([{ name: 'a.txt', data: 'hola' }]);
writeFileSync(join(OUT, 'mini.zip'), z);

// unzip -t
if (has('unzip')) {
  try {
    const out = execFileSync('unzip', ['-t', file], { encoding: 'utf8' });
    ok(/No errors detected/.test(out), 'unzip -t sin errores');
  } catch (e) { ok(false, 'unzip -t: ' + e.message); }
} else console.log('(sin unzip)');

// python3: zipfile + XML bien formado + estructura; openpyxl si está
if (has('python3')) {
  const py = `
import sys, zipfile, xml.dom.minidom
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None, 'CRC'
names = z.namelist()
need = ['[Content_Types].xml','_rels/.rels','xl/workbook.xml','xl/_rels/workbook.xml.rels','xl/styles.xml','xl/worksheets/sheet1.xml']
for n in need: assert n in names, 'falta ' + n
for n in names:
    if n.endswith('.xml') or n.endswith('.rels'):
        xml.dom.minidom.parseString(z.read(n))
for i in z.infolist(): assert i.compress_type == 0
s1 = z.read('xl/worksheets/sheet1.xml').decode('utf-8')
assert 'Concierto de Aranjuez' in s1 and '&lt;etiquetas&gt;' in s1 and '\\u0007' not in s1
print('python ok', len(names))
try:
    import openpyxl
    wb = openpyxl.load_workbook(sys.argv[1])
    assert wb.sheetnames[:4] == ['Pases','Sesiones','Notas','Caja'], wb.sheetnames
    ws = wb['Pases']
    assert ws['A1'].value == 'Número' and ws['A1'].font.b
    assert ws['I2'].value == 6
    print('openpyxl ok')
except ImportError:
    print('(sin openpyxl)')
`;
  try {
    const out = execFileSync('python3', ['-I', '-c', py, file], { encoding: 'utf8' });
    process.stdout.write(out);
    ok(/python ok/.test(out), 'python: zip y XML válidos');
  } catch (e) { ok(false, 'python: ' + (e.stderr || e.message)); }
}

// xmllint
if (has('xmllint') && has('unzip')) {
  const dir = join(OUT, 'unz');
  mkdirSync(dir, { recursive: true });
  execFileSync('unzip', ['-o', '-q', file, '-d', dir]);
  const parts = ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml',
    ...sheets.map((_, i) => `xl/worksheets/sheet${i + 1}.xml`)];
  for (const p of parts) {
    try { execFileSync('xmllint', ['--noout', join(dir, p)], { stdio: 'pipe' }); ok(true, p); } catch (e) { ok(false, 'xmllint ' + p + ': ' + e.stderr); }
  }
}

// LibreOffice: abre el libro y exporta cada hoja a CSV (si está instalado)
const soffice = ['soffice', 'libreoffice'].find(has);
if (soffice && !process.env.SKIP_SOFFICE) {
  const csvDir = join(OUT, 'csv');
  mkdirSync(csvDir, { recursive: true });
  try {
    execFileSync(soffice, [
      '-env:UserInstallation=file://' + join(OUT, 'lo-profile'), '--headless', '--convert-to',
      'csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,false,false,false,-1', '--outdir', csvDir, file,
    ], { stdio: 'pipe', timeout: 120000 });
    const csvs = readdirSync(csvDir).filter((f) => f.endsWith('.csv'));
    ok(csvs.length >= 4, 'LibreOffice exporta las hojas: ' + csvs.join(', '));
    const pases = csvs.find((f) => /Pases/.test(f)) || csvs[0];
    const txt = readFileSync(join(csvDir, pases), 'utf8');
    ok(txt.includes('Concierto de Aranjuez') && txt.includes('17/12/2026') && txt.includes('3:18'), 'LibreOffice lee fechas y duraciones');
    const caja = csvs.find((f) => /Caja/.test(f));
    if (caja) {
      const c = readFileSync(join(csvDir, caja), 'utf8');
      ok(/,25,11[.,]25,36[.,]25/.test(c), 'LibreOffice lee los totales de caja (25 + 11,25 = 36,25 €): ' + c.split('\n')[1]);
    }
  } catch (e) { ok(false, 'LibreOffice: ' + (e.stderr?.toString() || e.message)); }
} else console.log('(sin LibreOffice)');

ok(existsSync(file), 'archivo escrito');
console.log(`${checks - fails}/${checks} comprobaciones correctas`);
if (fails) process.exit(1);
