// Turns the rows found by pdf-rows.js into normalized intake records.
//
// Output records follow the meal planner's IntakeLog / ImportBatch contract:
// per-food records (granularity "item") and per-day records (granularity
// "daily"). ownerUserId and importBatchId are added by the app when it saves
// them to the signed-in person's private storage.
//
// Rules:
// - An empty cell means "not reported" and becomes null, never 0.
// - Day headers have no year; it comes from the report title's date range.
// - Parsed foods must add up to MyNetDiary's own meal and day totals, within
//   rounding. Any mismatch is an error and the result is not ok.
// - replaceRange covers the whole report period, because days with nothing
//   logged are left out of the report and must still be cleared on re-import.

import { MAPPING_VERSION, GRADE_KEY, columnKey, DAY_HEADER, MONTHS, TITLE, ROW_LABELS } from './mapping.js';

export function parseFoodReport(table, { fileName = null } = {}) {
  const errors = [];
  const warnings = [...(table.warnings || [])];

  const period = parsePeriod(table.title);
  if (!period) errors.push('The report title has no date range, so dates cannot be worked out.');

  const columns = table.columns.map((c) => ({ label: c.label, ...columnKey(c.label) }));
  for (const c of columns) if (!c.known) warnings.push(`Unrecognized column "${c.label}" kept as "${c.key}".`);
  const keys = columns.map((c) => c.key);
  const nutrientKeys = keys.filter((k) => k !== GRADE_KEY);

  const days = [];
  const entries = [];
  let periodAverages = null;
  let day = null;
  let meal = null;

  const rowValues = (cells, parse) => {
    const nutrients = Object.fromEntries(nutrientKeys.map((k) => [k, null]));
    let grade = null;
    cells.forEach((cell, i) => {
      if (keys[i] === GRADE_KEY) grade = cell || null;
      else nutrients[keys[i]] = parse(cell);
    });
    return { nutrients, grade };
  };

  for (const row of table.rows) {
    if (row.type === 'day') {
      const date = period ? dayHeaderToDate(row.text, period) : null;
      if (period && !date) errors.push(`Could not place "${row.text}" inside the report period.`);
      day = { date, granularity: 'daily', source: 'mynetdiary', nutrients: null, foodGrade: null, meals: {}, target: null, entryCount: 0, possiblyIncomplete: false };
      days.push(day);
      meal = null;
      continue;
    }
    const label = row.label;
    if (ROW_LABELS.averages.test(label)) { periodAverages = rowValues(row.cells, summaryNumber).nutrients; continue; }
    if (ROW_LABELS.left.test(label) || ROW_LABELS.percent.test(label)) continue;
    if (!day) { warnings.push(`Skipped a row before the first day on page ${row.page}.`); continue; }
    if (ROW_LABELS.dayTotal.test(label)) {
      const v = rowValues(row.cells, summaryNumber);
      day.nutrients = v.nutrients;
      day.foodGrade = v.grade;
      continue;
    }
    if (ROW_LABELS.target.test(label)) {
      day.target = rowValues(row.cells, plainNumber).nutrients;
      continue;
    }
    if (isSubtotalRow(row)) {
      meal = label;
      const v = rowValues(row.cells, summaryNumber);
      day.meals[meal] = { nutrients: v.nutrients, foodGrade: v.grade };
      continue;
    }
    if (!label) { errors.push(`A food row on page ${row.page} has no name.`); continue; }
    if (!meal) { errors.push(`"${label}" on page ${row.page} is not under a meal.`); continue; }
    const v = rowValues(row.cells, plainNumber);
    const { name, brand } = splitBrand(label);
    const weight = parseWeight(row.weight);
    entries.push({
      date: day.date,
      meal,
      position: day.entryCount,
      granularity: 'item',
      source: 'mynetdiary',
      foodName: name,
      brand,
      description: label,
      amount: row.amount || null,
      weight,
      grams: weight && weight.unit === 'g' ? weight.value : null,
      nutrients: v.nutrients,
      foodGrade: v.grade,
    });
    day.entryCount += 1;
  }

  // Cross-check: foods add up to meal totals, meals add up to day totals.
  for (const d of days) {
    if (!d.nutrients) { errors.push(`${d.date}: no "Day total" row found.`); continue; }
    const dayEntries = entries.filter((e) => e.date === d.date);
    for (const [mealName, m] of Object.entries(d.meals)) {
      const items = dayEntries.filter((e) => e.meal === mealName);
      checkSum(errors, `${d.date} ${mealName}`, items.map((e) => e.nutrients), m.nutrients, nutrientKeys);
    }
    checkSum(errors, `${d.date} day total`, dayEntries.map((e) => e.nutrients), d.nutrients, nutrientKeys);
    const kcal = d.nutrients.energy_kcal ?? 0;
    const targetKcal = d.target && d.target.energy_kcal;
    d.possiblyIncomplete = targetKcal ? kcal < 0.4 * targetKcal : kcal < 500;
  }

  const dates = days.map((d) => d.date).filter(Boolean);
  const duplicateDates = dates.filter((d, i) => dates.indexOf(d) !== i);
  if (duplicateDates.length) errors.push(`The report lists these dates twice: ${[...new Set(duplicateDates)].join(', ')}.`);
  if (!days.length) warnings.push('The report has no logged days in this period.');

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    batch: {
      source: 'mynetdiary',
      report: 'food',
      format: 'pdf',
      mappingVersion: MAPPING_VERSION,
      fileName,
      period,
      replaceRange: period,
      counts: { days: days.length, entries: entries.length },
      columns,
      periodAverages,
    },
    days,
    entries,
  };
}

function isSubtotalRow(row) {
  if (row.amount || row.weight) return false;
  return row.cells.some((c) => c && /^-?[\d,.]*\s*(cals|g|mg)$/.test(c));
}

export function plainNumber(cell) {
  if (cell == null) return null;
  const s = String(cell).replace(/,/g, '').trim();
  if (!s) return null;
  const m = s.match(/^-?\d+(\.\d+)?/);
  return m ? Number(m[0]) : null;
}

export function summaryNumber(cell) {
  if (cell == null) return null;
  const s = String(cell).replace(/,/g, '').trim();
  const m = s.match(/^(-?\d+(?:\.\d+)?)\s*[a-z%]*$/i);
  return m ? Number(m[1]) : null; // a bare unit ("g") means nothing was reported
}

export function splitBrand(label) {
  const i = label.toLowerCase().lastIndexOf(' by ');
  if (i <= 0) return { name: label, brand: null };
  return { name: label.slice(0, i).trim(), brand: label.slice(i + 4).trim() || null };
}

export function parseWeight(text) {
  if (!text) return null;
  const s = text.replace(/,/g, '').trim();
  const m = s.match(/^(\d+(?:\.\d+)?)\s*(g|ml)$/i);
  if (m) return { value: Number(m[1]), unit: m[2].toLowerCase(), text };
  return { value: null, unit: null, text }; // e.g. "1cn", "2sftg": MyNetDiary's own unit codes
}

export function parsePeriod(title) {
  const m = title && title.match(TITLE);
  if (!m) return null;
  const toIso = (mo, d, y) => {
    const year = y.length === 2 ? 2000 + Number(y) : Number(y);
    return `${year}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  };
  return { start: toIso(m[1], m[2], m[3]), end: toIso(m[4], m[5], m[6]) };
}

export function dayHeaderToDate(text, period) {
  const m = text.match(DAY_HEADER);
  if (!m) return null;
  const month = MONTHS.indexOf(m[2]) + 1;
  const dayOfMonth = Number(m[3]);
  if (!month) return null;
  const startYear = Number(period.start.slice(0, 4));
  const endYear = Number(period.end.slice(0, 4));
  for (let y = startYear; y <= endYear; y++) {
    const d = new Date(Date.UTC(y, month - 1, dayOfMonth));
    if (d.getUTCMonth() !== month - 1) continue; // no such day, e.g. FEB 30
    const iso = d.toISOString().slice(0, 10);
    if (iso >= period.start && iso <= period.end) return iso;
  }
  return null;
}

function checkSum(errors, where, parts, total, keys) {
  for (const k of keys) {
    const expected = total[k] ?? 0;
    const sum = parts.reduce((s, p) => s + (p[k] ?? 0), 0);
    const tolerance = 0.5 * parts.length + 0.5; // each printed value is rounded
    if (Math.abs(sum - expected) > tolerance) {
      errors.push(`${where}: ${k} adds up to ${round(sum)} but MyNetDiary shows ${expected}.`);
    }
  }
}

const round = (n) => Math.round(n * 10) / 10;
