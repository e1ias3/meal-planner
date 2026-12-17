import test from 'node:test';
import assert from 'node:assert/strict';
import { pagesToTable, ReportFormatError } from '../pdf-rows.js';
import { parseFoodReport, splitBrand, parseWeight, summaryNumber, plainNumber, dayHeaderToDate } from '../parse.js';
import { MAPPING_VERSION } from '../mapping.js';
import { buildPages, sampleSpec, DEFAULT_COLUMNS } from './synthetic-report.js';

const run = (spec) => parseFoodReport(pagesToTable(buildPages(spec)), { fileName: 'week.pdf' });

test('parses a report into daily and per-food records', () => {
  const r = run(sampleSpec());
  assert.deepEqual(r.errors, []);
  assert.equal(r.ok, true);
  assert.deepEqual(r.days.map((d) => d.date), ['2026-12-14', '2026-12-16']);
  assert.equal(r.entries.length, 6);
  assert.equal(r.batch.mappingVersion, MAPPING_VERSION);
  assert.equal(r.batch.fileName, 'week.pdf');
  assert.deepEqual(r.batch.counts, { days: 2, entries: 6 });
  assert.deepEqual(r.batch.period, { start: '2026-12-14', end: '2026-12-16' });
});

test('re-import replaces the whole period, including days with nothing logged', () => {
  const r = run(sampleSpec());
  assert.deepEqual(r.batch.replaceRange, { start: '2026-12-14', end: '2026-12-16' });
  assert.ok(!r.days.some((d) => d.date === '2026-12-15'));
});

test('food rows keep name, brand, amount, weight and grade', () => {
  const [oats, apple, yogurt] = run(sampleSpec()).entries;
  assert.equal(oats.foodName, 'Rolled oats');
  assert.equal(oats.brand, 'example mills');
  assert.equal(oats.meal, 'Breakfast');
  assert.equal(oats.amount, '0.5 cup');
  assert.deepEqual(oats.weight, { value: 40, unit: 'g', text: '40g' });
  assert.equal(oats.grams, 40);
  assert.equal(oats.foodGrade, 'A');
  assert.equal(oats.granularity, 'item');
  assert.equal(oats.source, 'mynetdiary');
  // wrapped amount lines join in reading order
  assert.equal(apple.amount, '1 medium, about 3" diameter');
  assert.equal(apple.brand, null);
  // wrapped name lines join, and the brand is taken from the last " by "
  assert.equal(yogurt.foodName, 'Plain greek yogurt nonfat single serve cup');
  assert.equal(yogurt.brand, 'sample dairy co');
  // MyNetDiary unit codes are kept as text without grams
  assert.deepEqual(yogurt.weight, { value: null, unit: null, text: '1cp' });
  assert.equal(yogurt.grams, null);
});

test('empty cells are null, never zero', () => {
  const apple = run(sampleSpec()).entries[1];
  assert.equal(apple.nutrients.energy_kcal, 95);
  assert.equal(apple.nutrients.fat_g, null);
  assert.equal(apple.nutrients.protein_g, null);
  assert.equal(apple.nutrients.sodium_mg, null);
});

test('day totals, meal totals and targets are read', () => {
  const [d1] = run(sampleSpec()).days;
  assert.equal(d1.granularity, 'daily');
  assert.equal(d1.nutrients.energy_kcal, 330);
  assert.equal(d1.nutrients.trans_fat_g, null); // printed as a bare "g"
  assert.equal(d1.meals.Breakfast.nutrients.carbs_g, 57);
  assert.equal(d1.target.energy_kcal, 1800);
  assert.equal(d1.target.sodium_mg, 2300);
  assert.equal(d1.target.sat_fat_g, null);
  assert.equal(d1.target.trans_fat_g, 0);
  assert.equal(d1.entryCount, 3);
});

test('a day logged well under target is flagged as possibly incomplete', () => {
  const r = run(sampleSpec());
  assert.equal(r.days[0].possiblyIncomplete, true); // 330 of 1,800 kcal
  const spec = sampleSpec();
  spec.sections[0].target = ['600', '', '', '', '', '', '', '', '', ''];
  assert.equal(run(spec).days[0].possiblyIncomplete, false);
});

test('a food that does not add up to the meal total stops the import', () => {
  const spec = sampleSpec();
  spec.sections[0].meals[0].foods[0].cells[0] = '450'; // oats: 450 instead of 150
  const r = run(spec);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.includes('2026-12-14 Breakfast') && e.includes('energy_kcal')));
});

test('dates across a new year get the right year', () => {
  const spec = sampleSpec({ title: 'MyNetDiary Summary from 12/30/26 to 01/02/27' });
  spec.sections[0].day = 'THURSDAY, DEC 31';
  spec.sections[1].day = 'FRIDAY, JAN 1';
  assert.deepEqual(run(spec).days.map((d) => d.date), ['2026-12-31', '2027-01-01']);
});

test('a day outside the report period is an error', () => {
  const spec = sampleSpec();
  spec.sections[1].day = 'MONDAY, DEC 28';
  const r = run(spec);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.includes('DEC 28')));
});

test('a report without its title date range cannot be dated', () => {
  const r = run(sampleSpec({ title: null }));
  assert.equal(r.ok, false);
  assert.ok(r.errors[0].includes('date range'));
});

test('a PDF that is not a Food Report is refused', () => {
  assert.throws(() => pagesToTable(buildPages(sampleSpec({ noHeaders: true }))), ReportFormatError);
  assert.throws(() => pagesToTable([{ items: [{ str: 'Hello', x: 10, y: 10, w: 20, rotated: false }] }]), ReportFormatError);
});

test('an extra nutrient column is kept under a derived key with a warning', () => {
  const columns = [...DEFAULT_COLUMNS, 'Potassium, mg'];
  const spec = sampleSpec({ columns });
  const add = (cells, v) => cells.push(v);
  add(spec.averages, '300mg');
  for (const s of spec.sections) {
    for (const m of s.meals) {
      add(m.total, '300mg');
      m.foods.forEach((f, i) => add(f.cells, i === 0 ? '300' : ''));
    }
    add(s.dayTotal, '300mg');
    add(s.target, '');
  }
  const r = run(spec);
  assert.equal(r.ok, true, r.errors.join('; '));
  assert.equal(r.entries[0].nutrients.potassium_mg, 300);
  assert.ok(r.warnings.some((w) => w.includes('Potassium, mg')));
});

test('other report sections in the same PDF are ignored with a warning', () => {
  const r = run(sampleSpec({ extraTitle: 'MyNetDiary Exercise Report' }));
  assert.equal(r.ok, true, r.errors.join('; '));
  assert.equal(r.entries.length, 6);
  assert.ok(r.warnings.some((w) => w.includes('Exercise Report')));
});

test('the report can span pages', () => {
  const spec = sampleSpec();
  // Repeat the second day's meal so the table runs past one page.
  const base = spec.sections[1];
  spec.title = 'MyNetDiary Summary from 12/14/26 to 12/31/26';
  for (let d = 17; d <= 31; d++) {
    const weekday = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'][new Date(Date.UTC(2026, 11, d)).getUTCDay()];
    spec.sections.push({ ...base, day: `${weekday}, DEC ${d}` });
  }
  const pages = buildPages(spec);
  assert.ok(pages.length > 1);
  const r = parseFoodReport(pagesToTable(pages));
  assert.equal(r.ok, true, r.errors.join('; '));
  assert.equal(r.days.length, 17);
  assert.equal(r.entries.length, 3 + 16 * 3);
});

test('value helpers', () => {
  assert.equal(summaryNumber('1,308cals'), 1308);
  assert.equal(summaryNumber('-9g'), -9);
  assert.equal(summaryNumber('g'), null);
  assert.equal(plainNumber('2,300'), 2300);
  assert.equal(plainNumber(''), null);
  assert.deepEqual(splitBrand('Turkey chili by sample foods'), { name: 'Turkey chili', brand: 'sample foods' });
  assert.deepEqual(splitBrand('Bananas raw'), { name: 'Bananas raw', brand: null });
  assert.deepEqual(parseWeight('360ml'), { value: 360, unit: 'ml', text: '360ml' });
  assert.equal(dayHeaderToDate('SUNDAY, FEB 30', { start: '2026-02-01', end: '2026-03-31' }), null);
  assert.equal(dayHeaderToDate('SUNDAY, MAR 1', { start: '2026-02-01', end: '2026-03-31' }), '2026-03-01');
});
