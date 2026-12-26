// Browser-side Excel import: parsing, cleaning and validation. Pure functions + SheetJS (global XLSX).
import { key, boxKey as hkey, words, clean, canonBrand, isBrandWord, recordKeys, dupKey, BRAND_NAMES, HEADER_BRANDS } from './normalize.js';

export const TEMPLATE_HEADERS = ['Brand', 'Model', 'Model Number', 'Box Number', 'Variant', 'RAM', 'Storage', 'Color', 'Quantity', 'Notes'];
export const FIELDS = ['brand', 'model', 'model_number', 'box_number', 'variant', 'ram', 'storage', 'color', 'imei', 'quantity', 'notes'];
export const FIELD_LABELS = { brand: 'Brand', model: 'Model', model_number: 'Model Number', box_number: 'Box Number', variant: 'Variant', ram: 'RAM', storage: 'Storage', color: 'Color', imei: 'IMEI', quantity: 'Quantity', notes: 'Notes' };
const SYNONYMS = {
  brand: ['brand', 'make', 'company', 'manufacturer'],
  model: ['model', 'modelname', 'name', 'product', 'phone', 'mobile', 'item'],
  model_number: ['modelnumber', 'modelno', 'modelnum', 'mn', 'sku', 'partno', 'code', 'modelcode'],
  box_number: ['boxnumber', 'boxno', 'box', 'cbno', 'cb', 'shno', 'slno', 'srno', 'sno', 'location', 'bin', 'boxnum'],
  variant: ['variant', 'version'], ram: ['ram', 'memory'], storage: ['storage', 'rom'], color: ['color', 'colour'],
  imei: ['imei'], quantity: ['quantity', 'qty', 'units', 'stock', 'count'], notes: ['notes', 'note', 'remarks', 'comment', 'comments'],
};

/** Read an ArrayBuffer (.xlsx / .xls) into sheets of {name, headers, rows}. */
export function readWorkbook(arrayBuffer) {
  const wb = XLSX.read(arrayBuffer, { type: 'array' });
  const sheets = [];
  for (const name of wb.SheetNames) {
    const aoa = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '', blankrows: false, raw: false });
    const rows = aoa.filter((r) => r.some((c) => clean(c) !== ''));
    if (rows.length < 2) continue;
    const headers = rows[0].map((h, i) => clean(h) || `Column ${i + 1}`);
    sheets.push({ name, headers, rows: rows.slice(1) });
  }
  return sheets;
}


export const KNOWN_BRANDS = [...new Set(Object.values(BRAND_NAMES))];
/** Look at every sheet in a workbook and decide which one holds the glass list, and in which layout. Nothing is guessed silently: the result is shown to the admin. */
export function pickSheet(sheets) {
  let best = null;
  sheets.forEach((s, i) => {
    const name = hkey(s.name);
    if (/readme|instruction|lists?$|duplicat|flag|summary|boxmaster/.test(name)) return;
    const flat = suggestFlat(s.headers), hasBrandCol = !!flat.brand;
    const flatOk = !!(flat.model && flat.box_number);
    const chart = suggestChart(s.headers), chartOk = chart.brandColumns.length >= 3;
    let score = 0, mode = '';
    if (flatOk) { score = 50 + (hasBrandCol ? 20 : 0) + (flat.variant ? 5 : 0) + (/glassdata|inventory/.test(name) ? 25 : 0); mode = 'flat'; }
    if (chartOk && chart.brandColumns.length * 5 + 40 > score) { score = chart.brandColumns.length * 5 + 40; mode = 'chart'; }
    if (score && (!best || score > best.score)) best = { index: i, mode, score };
  });
  return best;
}
/** Box numbers listed on a "Box Master" sheet (if the file has one) so new boxes in Glass Data can be recognised. */
export function boxMasterKeys(sheets, info) {
  const out = new Set();
  for (const s of sheets) {
    if (hkey(s.name) !== 'boxmaster') continue;
    const bi = s.headers.findIndex((h) => hkey(h) === 'boxnumber'); if (bi < 0) continue;
    const li = s.headers.findIndex((h) => /^boxlabel/.test(hkey(h))), ci = s.headers.findIndex((h) => hkey(h) === 'code');
    for (const r of s.rows) { const v = clean(r[bi]); if (!v) continue; out.add(hkey(v)); if (info) info.set(hkey(v), { label: li >= 0 ? clean(r[li]) : '', code: ci >= 0 ? clean(r[ci]) : '' }); }
  }
  return out;
}

export function detectMode(headers) {
  const hk = headers.map((h) => hkey(h));
  const hasBox = hk.some((h) => SYNONYMS.box_number.includes(h));
  const brandCols = headers.filter((h) => BRAND_NAMES[key(h)] || HEADER_BRANDS[key(h)]);
  const hasModel = hk.some((h) => SYNONYMS.model.includes(h));
  return hasBox && brandCols.length >= 4 && !hk.includes('brand') ? 'chart' : hasModel || hk.includes('brand') ? 'flat' : brandCols.length >= 4 ? 'chart' : 'flat';
}

export function suggestFlat(headers) {
  const map = {}, used = new Set();
  for (const f of Object.keys(SYNONYMS)) {
    const idx = headers.findIndex((h, i) => !used.has(i) && SYNONYMS[f].includes(hkey(h)));
    if (idx >= 0) { map[f] = headers[idx]; used.add(idx); }
  }
  return map;
}

export function suggestChart(headers) {
  const hk = headers.map((h) => hkey(h));
  const box = headers[hk.findIndex((h) => SYNONYMS.box_number.includes(h))] || headers[0];
  const label = headers.find((h, i) => ['postermodel', 'poster', 'label', 'title'].includes(hk[i])) || '';
  const codeColumn = headers.find((h, i) => hk[i] === 'code') || '';
  const brandColumns = headers.filter((h) => h !== box && h !== label && h !== codeColumn && (BRAND_NAMES[key(h)] || HEADER_BRANDS[key(h)])).map((h) => ({ column: h, brand: HEADER_BRANDS[key(h)] || canonBrand(h) }));
  return { boxColumn: box, labelColumn: label, codeColumn, brandColumns };
}

// ---------- compatibility-chart cell parsing ----------
const GEN = /^[2-6]g$/;
// Brands whose chart cells list bare numbers after a family name ("SPARK 4/7/8/8C"): the number inherits the family.
const FAMILY_BRANDS = new Set(['tecno', 'infinix', 'itel']);
const FAMILIES = new Set(['spark', 'camon', 'hot', 'smart', 'pop', 'note', 'zero', 'pova', 'phantom']);
const MODS = new Set(['pro', 'lite', 'plus', 'max', 'ultra', 'gaming', 'edition', 'power', 'prime', 'play', 'neo', 'fe', 'china', 'india', 'zoom']);
const CODELIKE = /^[a-z]{1,2}\d+[a-z]{0,3}(?:[45]g)?$/;
/** Break one run of words into separate models when it clearly holds several ("G10 G10 POWER", "A16 A16S A17"). */
function splitModels(seg) {
  const out = []; let cur = [];
  for (const w of seg) {
    const prev = cur[cur.length - 1];
    const stem = (x) => x.replace(/\d.*$/, '');
    const repeated = !COMMON.has(w) && !GEN.test(w) && ((cur.includes(w) && (/\d/.test(w) || w.length >= 4 || FAMILY_PREFIX.has(w))) || (FAMILY_PREFIX.has(stem(w)) && stem(w).length >= 3 && cur.some((x) => stem(x) === stem(w))));
    const adjacentCodes = prev && CODELIKE.test(w) && (CODELIKE.test(prev) || MODS.has(prev) || GEN.test(prev) || /^20\d\d$/.test(prev)) && cur.length >= 1 && !(cur.length === 1 && FAMILY_PREFIX.has(prev));
    if (cur.length && (repeated || adjacentCodes)) { out.push(cur); cur = []; }
    cur.push(w);
  }
  if (cur.length) out.push(cur);
  return out;
}
const FAMILY_PREFIX = new Set(['note', 'spark', 'camon', 'hot', 'smart', 'pop', 'zero', 'pova', 'phantom', 'reno', 'narzo', 'nord', 'edge', 'moto', 'galaxy']);
const pretty = (m) => m.replace(/PROMAX/g, 'PRO MAX').replace(/([A-Z]{3,})(\d)/g, '$1 $2').replace(/(\d)(PRO|MAX|LITE|PLUS|ULTRA|NEO)\b/g, '$1 $2').replace(/\s+/g, ' ').trim();

/** Split one chart cell ("A1/A2(4G/5G)/REDMI NOTE 9") into clean model strings for a brand. */
export function parseChartCell(cell, brandName) {
  const brandKey = key(brandName);
  let text = String(cell ?? '');
  if (!clean(text)) return [];
  // "UV VIVO V50" boxes hold UV glass: strip the prefix and tag every model in the cell
  const uv = /^\s*uv\b/i.test(text);
  if (uv) text = text.replace(/^\s*uv\b[\s\-:]*/i, '');
  // protect slashes inside parentheses
  const protectedText = text.replace(/\(([^()]*)\)/g, (_, inner) => `(${inner.replace(/\//g, '¦')})`);
  const pieces = protectedText.split(/[\/\n\r,;]+/);

  // expand "(4G/5G)" groups
  const expanded = [];
  for (const p of pieces) {
    const m = p.match(/^(.*?)\(([^()]*)\)(.*)$/);
    if (m) {
      const parts = m[2].split('¦').map((s) => s.trim()).filter(Boolean);
      if (parts.length && parts.every((s) => GEN.test(s.toLowerCase()))) {
        if (m[1].trim()) expanded.push(`${m[1]} ${m[3]}`);
        for (const g of parts) expanded.push(`${m[1]} ${g} ${m[3]}`);
        continue;
      }
      expanded.push(`${m[1]} ${m[3]}`); // drop non-generation notes such as "(india)"
    } else expanded.push(p.replace(/¦/g, ' '));
  }

  const results = [];
  let lastBase = null;
  let family = null;
  for (const piece of expanded) {
    let ws = words(piece).flatMap((w) => (brandKey.length >= 4 && w.length > brandKey.length && w.startsWith(brandKey) ? [brandKey, w.slice(brandKey.length)] : [w]));
    if (!ws.length) continue;
    // a lone "5G" continues the previous model ("RENO 13F 4G/5G")
    if (ws.length === 1 && GEN.test(ws[0]) && lastBase) {
      const base = lastBase.slice();
      if (GEN.test(base[base.length - 1] || '')) base.pop();
      ws = [...base, ws[0]];
    }
    // split where the brand name is repeated mid-text ("REDMI A REDMI B")
    const segs = [];
    let cur = [];
    for (const w of ws) {
      if (w === brandKey && cur.length && brandKey !== 'mi') { segs.push(cur); cur = [w]; } else cur.push(w);
    }
    segs.push(cur);
    for (let seg of segs) {
      let brand = brandName;
      while (seg.length && seg[0] === brandKey) seg = seg.slice(1);
      if (seg.length > 1 && isBrandWord(seg[0]) && seg[0] !== brandKey) { brand = canonBrand(seg[0]); seg = seg.slice(1); }
      if (!seg.length || (seg.length === 1 && GEN.test(seg[0]) && !lastBase)) continue;
      lastBase = seg;
      let inferred = '';
      if (FAMILY_BRANDS.has(key(brand))) {
        if (FAMILIES.has(seg[0])) family = seg[0];
        else if (family && /^\d/.test(seg[0]) && !GEN.test(seg[0])) { seg = [family, ...seg]; inferred = family.toUpperCase(); }
        else if (!/^\d/.test(seg[0])) family = null;
      }
      for (const part of splitModels(seg)) results.push({ brand, model: pretty(part.join(' ').toUpperCase()), inferred, glass: uv ? 'UV' : '' });
    }
  }
  return results;
}

var COMMON = new Set(['pro', 'plus', 'lite', 'max', 'ultra', 'neo', 'gt', 'prime', 'power', 'play', 'core', 'edition', 'china', 'india']);
function reviewReason(model) {
  const ws = model.toLowerCase().split(' ');
  if (model.length > 34 || ws.length >= 6) return 'Long entry - may be several models joined without a "/"';
  const seen = new Set();
  const full = new Set();
  for (const w of ws) {
    if (w.length >= 3 && !COMMON.has(w) && !/^\d?g$/.test(w)) { if (full.has(w)) return 'Repeated word - may be several models joined without a "/"'; full.add(w); }
    const stem = w.replace(/\d+[a-z]?$/, '');
    if (stem.length >= 3 && !COMMON.has(stem) && !/^\d?g$/.test(stem)) {
      if (seen.has(stem)) return 'Repeated word - may be several models joined without a "/"';
      seen.add(stem);
    }
  }
  return '';
}

// ---------- analysis ----------
/**
 * Turn a sheet + config into candidate records and validation results.
 * existing: Set of "brand|model|number|box" keys already in the database (from the existing_keys() function).
 */
export function analyze(sheet, cfg, existing) {
  const idx = Object.fromEntries(sheet.headers.map((h, i) => [h, i]));
  const cand = [], errors = [];
  const err = (row, reason, data) => errors.push({ row, reason, data });

  if (cfg.mode === 'chart') {
    const c = cfg.chart || {};
    const bi = idx[c.boxColumn];
    if (bi == null) throw new Error('Choose the column that holds the box number');
    const cols = (c.brandColumns || []).filter((b) => idx[b.column] != null && clean(b.brand));
    if (!cols.length) throw new Error('Choose at least one brand column');
    sheet.rows.forEach((r, i) => {
      const rowNo = i + 2, box = clean(r[bi]);
      const label = c.labelColumn && idx[c.labelColumn] != null ? clean(r[idx[c.labelColumn]]) : '';
      const code = c.codeColumn && idx[c.codeColumn] != null ? clean(r[idx[c.codeColumn]]) : '';
      if (!box) { if (cols.some((b) => clean(r[idx[b.column]]))) err(rowNo, 'Missing box number', { label }); return; }
      const before = cand.length;
      for (const b of cols) for (const m of parseChartCell(r[idx[b.column]], canonBrand(b.brand))) {
        cand.push({ row: rowNo, rec: { brand: m.brand, model: m.model, model_number: '', box_number: box, variant: m.glass || '', ram: '', storage: '', color: '', imei: '', quantity: null,
          notes: m.inferred ? `Model family "${m.inferred}" inferred from the entry before it in the chart` : '', extra: { ...(label ? { poster_model: label } : {}), ...(code ? { box_code: code } : {}) }, review_reason: reviewReason(m.model) } });
      }
      // A box with a label but no compatibility list still holds that model: take it from the label.
      if (cand.length === before && label) {
        const lw = words(label), lb = lw.length > 1 && isBrandWord(lw[0]) ? canonBrand(lw[0]) : '';
        if (lb) for (const m of parseChartCell(label, lb)) cand.push({ row: rowNo, rec: { brand: m.brand, model: m.model, model_number: '', box_number: box, variant: m.glass || '', ram: '', storage: '', color: '', imei: '', quantity: null,
          notes: 'Taken from the box label (this box has no compatibility list)', extra: { ...(label ? { poster_model: label } : {}), ...(code ? { box_code: code } : {}) }, review_reason: '' } });
      }
    });
  } else {
    const map = cfg.flat?.mapping || {};
    if (!map.model) throw new Error('Map a column to Model');
    if (!map.box_number) throw new Error('Map a column to Box Number');
    const mapped = new Set(Object.values(map));
    sheet.rows.forEach((r, i) => {
      const rowNo = i + 2;
      const get = (f) => (map[f] && idx[map[f]] != null ? clean(r[idx[map[f]]]) : '');
      const rec = Object.fromEntries(FIELDS.map((f) => [f, get(f)]));
      rec.brand = canonBrand(rec.brand);
      const data = { brand: rec.brand, model: rec.model, model_number: rec.model_number, box_number: rec.box_number };
      if (!rec.model && !rec.box_number && !rec.brand) return;            // completely empty line (e.g. formula-only rows)
      if (!rec.model) return err(rowNo, 'Missing model name', data);
      if (!rec.box_number) return err(rowNo, 'Missing box number', data);
      if (map.brand && !rec.brand) return err(rowNo, 'Missing brand', data);
      if (rec.brand && cfg.knownBrands && !cfg.knownBrands.has(key(rec.brand))) return err(rowNo, `Brand "${rec.brand}" is not a known brand. Check the spelling (or add the brand first)`, data);
      if (rec.quantity === '') rec.quantity = null;
      else if (!/^\d+$/.test(rec.quantity)) return err(rowNo, `Quantity "${rec.quantity}" is not a whole number`, data);
      else rec.quantity = Number(rec.quantity);
      if (rec.variant) { if (/^uv(\s*(glass|glue))?$/i.test(rec.variant)) rec.variant = 'UV'; else if (cfg.strictVariant) return err(rowNo, `Variant "${rec.variant}" must be empty or UV`, data); }
      rec.extra = {};
      const bi = cfg.boxInfo && cfg.boxInfo.get(hkey(rec.box_number)); if (bi) { if (bi.label) rec.extra.poster_model = bi.label; if (bi.code) rec.extra.box_code = bi.code; }
      if (cfg.flat?.keepExtra) sheet.headers.forEach((h, j) => { if (!mapped.has(h) && clean(r[j])) rec.extra[h] = clean(r[j]); });
      rec.review_reason = rec.brand ? '' : 'No brand given';
      // Several models joined with "/" in one cell: split into separate records (same rules as the chart import)
      if (cfg.splitModels !== false && /[\/,;]/.test(rec.model)) {
        const parts = parseChartCell(rec.model, rec.brand || '');
        if (parts.length > 1) { for (const m of parts) cand.push({ row: rowNo, rec: { ...rec, brand: rec.brand || m.brand, model: m.model, variant: rec.variant || m.glass || '', notes: rec.notes || 'Split from "' + rec.model + '"' } }); return; }
        if (parts.length === 1) rec.model = parts[0].model;
      }
      cand.push({ row: rowNo, rec });
    });
  }

  if (cfg.knownBoxes && cfg.knownBoxes.size && !cfg.allowNewBoxes) {
    for (let i = cand.length - 1; i >= 0; i--) {
      const bk = hkey(cand[i].rec.box_number);
      if (!cfg.knownBoxes.has(bk)) { err(cand[i].row, `Box ${cand[i].rec.box_number} does not exist yet. Check the number, or tick "Allow new boxes"`, { brand: cand[i].rec.brand, model: cand[i].rec.model, model_number: '', box_number: cand[i].rec.box_number }); cand.splice(i, 1); }
    }
    errors.sort((a, b) => a.row - b.row);
  }
  const seen = new Map(), toImport = [], dupFile = [], dupDb = [];
  for (const c of cand) {
    const k = recordKeys(c.rec);
    const dk = [k.brand_key, k.model_key, k.number_key, k.box_key].join('|');
    if (seen.has(dk)) { dupFile.push({ row: c.row, rec: c.rec, firstRow: seen.get(dk) }); continue; }
    seen.set(dk, c.row);
    if (existing.has(dk)) { dupDb.push({ row: c.row, rec: c.rec }); if (cfg.skipExisting !== false) continue; c.rec.review_reason ||= 'Possible duplicate of an existing record'; }
    toImport.push(c);
  }
  return { totalRows: sheet.rows.length, candidates: cand.length, toImport, errors, dupFile, dupDb, flagged: toImport.filter((c) => c.rec.review_reason).length };
}

/** Database row for a candidate record (keys computed with the same normaliser the search uses). */
export function toDbRow(rec, batchId, source = 'import') {
  const k = recordKeys(rec);
  return {
    brand: rec.brand, model: rec.model, model_number: rec.model_number || '', box_number: rec.box_number,
    variant: rec.variant || '', ram: rec.ram || '', storage: rec.storage || '', color: rec.color || '', imei: rec.imei || '',
    quantity: rec.quantity ?? null, notes: rec.notes || '', extra: rec.extra || {}, review_reason: rec.review_reason || '',
    source, batch_id: batchId ?? null, ...k,
  };
}

// ---------- Excel output ----------
export function downloadXlsx(filename, headers, rows) {
  const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
  ws['!cols'] = headers.map((h) => ({ wch: Math.max(12, h.length + 2) }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Inventory');
  XLSX.writeFile(wb, filename);
}
export const downloadTemplate = () => downloadXlsx('inventory-template.xlsx', TEMPLATE_HEADERS, [
  ['Samsung', 'Galaxy A15', 'SM-A155F', 'BOX-102', '8GB/128GB', '8GB', '128GB', 'Blue', 8, 'Example row - delete me'],
  ['Apple', 'iPhone 15', 'A3090', 'BOX-205', '', '6GB', '128GB', 'Black', 2, ''],
]);
