// Turns positioned PDF text items into logical table rows.
//
// Input: pages as [{ items: [{ str, x, y, w, rotated }] }], where x/y are PDF
// points (y grows upward, as pdf.js reports it) and `rotated` marks vertical
// text, which the Food Report uses for its column headers.
//
// The Food Report is a table whose nutrient columns are right-aligned. The
// "Averages over the period" row (or, failing that, the first "Day total" row)
// prints a token in every column, so its tokens give each column's right edge.
// Rows are found from the y positions of the tokens in the nutrient area; the
// wrapped lines of a food name or amount are attached to the nearest row.

import {
  DAY_HEADER, TITLE, FOOD_REPORT_TITLE, OTHER_REPORT_TITLE, GRADE, ROW_LABELS,
} from './mapping.js';

const ROW_MERGE = 8;        // tokens of one row printed up to 8pt apart (Target row)
const ROW_REACH = 24;       // wrapped lines sit at most this far from their row
const LEFT_GAP = 15;        // gap between the x-starts of the name, amount and weight columns
const RIGHT_TOLERANCE = 2;  // right-aligned values end within 2pt of their column edge

const clean = (s) => s.replace(/\s+/g, ' ').trim();

export class ReportFormatError extends Error {
  constructor(message) { super(message); this.name = 'ReportFormatError'; }
}

export function pagesToTable(pages) {
  const warnings = [];
  let title = null;
  let headerItems = null;
  for (const page of pages) {
    for (const it of page.items) {
      const s = clean(it.str);
      if (!title && TITLE.test(s)) title = s;
    }
    const rot = page.items.filter((it) => it.rotated && clean(it.str));
    if (!headerItems && rot.length) headerItems = rot;
  }
  if (!headerItems) throw new ReportFormatError('No column headers found. Is this a MyNetDiary Food Report PDF?');

  // Column headers, left to right. Long labels may be split into several items.
  const headers = groupBy(headerItems.slice().sort((a, b) => a.x - b.x), (a, b) => Math.abs(a.x - b.x) < 4)
    .map((g) => clean(g.sort((a, b) => a.y - b.y).map((i) => i.str).join(' ')));

  // Column right edges from a row that prints every column.
  const all = pages.flatMap((p, pageIndex) => p.items.map((it) => ({ ...it, s: clean(it.str), pageIndex })));
  const refLabel = all.find((it) => ROW_LABELS.averages.test(it.s)) || all.find((it) => ROW_LABELS.dayTotal.test(it.s));
  if (!refLabel) throw new ReportFormatError('No "Averages over the period" or "Day total" row found.');
  const refTokens = all
    .filter((it) => it.pageIndex === refLabel.pageIndex && !it.rotated && it.s && Math.abs(it.y - refLabel.y) < 2 && it !== refLabel && it.x > refLabel.x + refLabel.w)
    .sort((a, b) => a.x - b.x);
  if (refTokens.length !== headers.length) {
    throw new ReportFormatError(`Found ${headers.length} column headers but ${refTokens.length} values in the reference row.`);
  }
  const columns = headers.map((label, i) => ({
    label,
    right: refTokens[i].x + refTokens[i].w,
    isGrade: GRADE.test(refTokens[i].s),
  }));
  // Every column is right-aligned, so a token belongs to the nutrient area when
  // its right edge lines up with a column's right edge. Everything else to the
  // left of the first column is the name, amount or weight.
  const firstRight = columns[0].right;
  const isNutrient = (it) => columns.some((c) => Math.abs(c.right - (it.x + it.w)) <= RIGHT_TOLERANCE);
  const isLeft = (it) => !isNutrient(it) && it.x + it.w < firstRight;

  // x-starts of the left-hand columns (name, amount, weight).
  const leftStarts = [...new Set(all.filter((it) => !it.rotated && it.s && isLeft(it)).map((it) => it.x))].sort((a, b) => a - b);
  const leftClusters = groupBy(leftStarts, (a, b) => b - a < LEFT_GAP).map((g) => g[0] - 1);
  const amountX = leftClusters[1] ?? Infinity;
  const weightX = leftClusters[2] ?? Infinity;
  if (leftClusters.length < 3) warnings.push('Could not tell the amount and weight columns apart; weights may be missing.');

  const rows = [];
  let inFoodReport = false;
  let sawFoodReportTitle = false;
  const ignoredSections = new Set();

  for (let pageIndex = 0; pageIndex < pages.length; pageIndex++) {
    const items = all.filter((it) => it.pageIndex === pageIndex && !it.rotated && it.s);
    const markers = [];
    const rest = [];
    for (const it of items) {
      if (!isNutrient(it) && (DAY_HEADER.test(it.s) || FOOD_REPORT_TITLE.test(it.s) || OTHER_REPORT_TITLE.test(it.s) || TITLE.test(it.s) || it.s === 'Analysis')) markers.push(it);
      else rest.push(it);
    }
    const anchors = groupBy(
      rest.filter(isNutrient).map((it) => it.y).sort((a, b) => b - a),
      (a, b) => a - b < ROW_MERGE,
    ).map((g) => ({ y: g.reduce((s, v) => s + v, 0) / g.length, items: [] }));

    const stray = [];
    for (const it of rest) {
      let best = null;
      for (const a of anchors) if (!best || Math.abs(a.y - it.y) < Math.abs(best.y - it.y)) best = a;
      if (best && Math.abs(best.y - it.y) <= ROW_REACH) best.items.push(it);
      else stray.push(it);
    }

    const events = [
      ...markers.map((m) => ({ y: m.y, marker: m })),
      ...anchors.map((a) => ({ y: a.y, anchor: a })),
    ].sort((a, b) => b.y - a.y);

    for (const ev of events) {
      if (ev.marker) {
        const s = ev.marker.s;
        if (FOOD_REPORT_TITLE.test(s)) { inFoodReport = true; sawFoodReportTitle = true; continue; }
        if (OTHER_REPORT_TITLE.test(s)) { inFoodReport = false; ignoredSections.add(s); continue; }
        if (DAY_HEADER.test(s) && inFoodReport) rows.push({ type: 'day', text: s, page: pageIndex + 1 });
        continue;
      }
      if (!inFoodReport) continue;
      rows.push(buildRow(ev.anchor.items, { columns, isNutrient, isLeft, amountX, weightX, page: pageIndex + 1 }));
    }
    // The "% of My Target" row is centered rather than right-aligned and is not
    // imported, so its stray values are expected.
    if (inFoodReport && stray.some((it) => !/^(\d+%|no|target)$/.test(it.s))) {
      warnings.push(`Page ${pageIndex + 1}: some text could not be matched to a table row.`);
    }
  }
  if (!sawFoodReportTitle) throw new ReportFormatError('This PDF has no "MyNetDiary Food Report" section.');
  for (const s of ignoredSections) warnings.push(`Ignored the "${s}" section; only the Food Report is imported.`);

  return { title, columns, rows, warnings };
}

function buildRow(items, { columns, isNutrient, isLeft, amountX, weightX, page }) {
  const byReading = items.slice().sort((a, b) => (b.y - a.y) || (a.x - b.x));
  const text = (pred) => clean(byReading.filter((i) => isLeft(i) && pred(i)).map((i) => i.s).join(' '));
  const label = text((i) => i.x < amountX);
  const amount = text((i) => i.x >= amountX && i.x < weightX);
  const weight = text((i) => i.x >= weightX);

  const cells = columns.map(() => null);
  for (const it of items.filter(isNutrient)) {
    // Skip words such as "Calories" printed under a target number, but keep a
    // bare unit ("g", "mg"), which is how an empty subtotal cell is printed.
    if (/^[A-Za-z.%]+$/.test(it.s) && !/^(g|mg|cals)$/.test(it.s) && !GRADE.test(it.s)) continue;
    const right = it.x + it.w;
    let best = 0;
    columns.forEach((c, i) => { if (Math.abs(c.right - right) < Math.abs(columns[best].right - right)) best = i; });
    if (columns[best].isGrade !== GRADE.test(it.s)) continue;
    cells[best] = cells[best] ? `${cells[best]} ${it.s}` : it.s;
  }
  return { type: 'row', label, amount, weight, cells, page };
}

function groupBy(sorted, sameGroup) {
  const groups = [];
  for (const v of sorted) {
    const g = groups[groups.length - 1];
    if (g && sameGroup(g[g.length - 1], v)) g.push(v);
    else groups.push([v]);
  }
  return groups;
}
