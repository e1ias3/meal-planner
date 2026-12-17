// Builds made-up Food Report pages as positioned text items, laid out like a
// real MyNetDiary PDF (same column positions, right-aligned values, rotated
// headers, wrapped names). No real person's data is used in these tests.

export const DEFAULT_COLUMNS = [
  'Calories', 'Total Fat, g', 'Carbs, g', 'Protein, g', 'Fd. Grade',
  'Sat. Fat, g', 'Trans Fat, g', 'Fiber, g', 'Add. Sugars, g', 'Sodium, mg',
];
const DEFAULT_RIGHTS = [281.3, 313.6, 346.2, 381.8, 398.1, 429.5, 463.8, 495.2, 537.7, 578.8];
const CHAR = 4.6;

const t = (str, x, y, extra = {}) => ({ str, x, y, w: str.length * CHAR, rotated: false, ...extra });
const right = (str, r, y) => t(str, r - str.length * CHAR, y);

// spec: { title, columns?, sections: [ { day: 'TUESDAY, DEC 15', meals: [...], dayTotal, target } ], averages, extraTitle? }
// A meal: { name, total: [cells], foods: [ { name: ['line 1', 'line 2'], amount: [...], weight, cells: [...] } ] }
// Cells are strings in column order; '' or null means an empty cell.
export function buildPages(spec) {
  const columns = spec.columns || DEFAULT_COLUMNS;
  const rights = columns.map((_, i) => DEFAULT_RIGHTS[i] ?? 578.8 + 40 * (i - DEFAULT_RIGHTS.length + 1));
  const items = [];
  let y = 750;
  const line = (h) => { y -= h; return y; };

  if (spec.title !== null) items.push(t(spec.title ?? 'MyNetDiary Summary from 12/14/26 to 12/16/26', 30, line(4)));
  items.push(t('Analysis', 30, line(40)));
  items.push(t('MyNetDiary Food Report', 30, line(40)));
  const headerY = line(40);
  if (!spec.noHeaders) columns.forEach((label, i) => items.push(t(label, rights[i] - 18, headerY, { rotated: true })));

  const valueRow = (label, cells, yy) => {
    items.push(t(label, 33, yy));
    cells.forEach((c, i) => { if (c) items.push(right(c, rights[i], yy)); });
  };
  if (spec.averages) valueRow('Averages over the period', spec.averages, line(40));

  for (const section of spec.sections) {
    items.push(t(section.day, 33, line(17)));
    for (const meal of section.meals) {
      valueRow(meal.name, meal.total, line(16.5));
      for (const food of meal.foods) {
        const lines = Math.max(food.name.length, (food.amount || []).length, 1);
        const top = line(16) ;
        const mid = top - ((lines - 1) * 10.2) / 2;
        food.name.forEach((s, i) => items.push(t(s, i === 0 ? 44.1 : 33, top - i * 10.2)));
        (food.amount || []).forEach((s, i) => items.push(t(s, 172.4, top - i * 10.2)));
        if (food.weight) items.push(t(food.weight, 213.8, top));
        food.cells.forEach((c, i) => { if (c) items.push(right(c, rights[i], mid)); });
        y = top - (lines - 1) * 10.2;
      }
    }
    if (section.dayTotal) valueRow('Day total', section.dayTotal, line(16));
    if (section.target) {
      const ty = line(26);
      items.push(t('Target', 33, ty));
      section.target.forEach((c, i) => { if (c) { items.push(right(c, rights[i], ty + 5)); items.push(t('Label', rights[i] - 28, ty - 5)); } });
    }
  }
  if (spec.extraTitle) {
    items.push(t(spec.extraTitle, 30, line(40)));
    valueRow('Something else', columns.map(() => '1'), line(20));
  }
  // Split onto pages of fixed height so page breaks are exercised.
  const pages = [];
  const pageHeight = 700;
  for (const it of items) {
    const index = Math.floor((750 - it.y) / pageHeight);
    const offset = index * pageHeight;
    (pages[index] ||= { items: [] }).items.push({ ...it, y: it.y + offset });
  }
  return pages.filter(Boolean);
}

// A small two-day report used by most tests.
export function sampleSpec(overrides = {}) {
  return {
    title: 'MyNetDiary Summary from 12/14/26 to 12/16/26',
    averages: ['415cals', '9g', '67g', '18g', 'B', '2g', 'g', '7g', '6g', '284mg'],
    sections: [
      {
        day: 'MONDAY, DEC 14',
        meals: [
          {
            name: 'Breakfast',
            total: ['330cals', '3g', '57g', '13g', 'A', '1g', 'g', '8g', '6g', '120mg'],
            foods: [
              { name: ['Rolled oats by example mills'], amount: ['0.5 cup'], weight: '40g', cells: ['150', '3', '27', '5', 'A', '1', '', '4', '', ''] },
              { name: ['Apples raw'], amount: ['1', 'medium,', 'about 3"', 'diameter'], weight: '182g', cells: ['95', '', '25', '', 'A', '', '', '4', '', ''] },
              { name: ['Plain greek yogurt nonfat', 'single serve cup by sample', 'dairy co'], amount: ['1 cup'], weight: '1cp', cells: ['85', '', '5', '8', 'A', '', '', '', '6', '120'] },
            ],
          },
        ],
        dayTotal: ['330cals', '3g', '57g', '13g', 'A', '1g', 'g', '8g', '6g', '120mg'],
        target: ['1,800', '60', '200', '90', '', '', '0', '28', '25', '2,300'],
      },
      {
        day: 'WEDNESDAY, DEC 16',
        meals: [
          {
            name: 'Lunch',
            total: ['500cals', '11g', '77g', '23g', 'B', '3g', 'g', '5g', '6g', '448mg'],
            foods: [
              { name: ['Whole wheat pasta cooked'], amount: ['1.5 cup'], weight: '210g', cells: ['260', '2', '56', '11', 'A', '', '', '5', '', '8'] },
              { name: ['Tomato basil sauce by sample', 'kitchen'], amount: ['0.5 cup'], weight: '125g', cells: ['90', '3', '13', '2', 'B', '', '', '', '6', '440'] },
              { name: ['Grilled chicken breast'], amount: ['2 oz'], weight: '56g', cells: ['150', '6', '8', '10', 'B+', '3', '', '', '', ''] },
            ],
          },
        ],
        dayTotal: ['500cals', '11g', '77g', '23g', 'B', '3g', 'g', '5g', '6g', '448mg'],
        target: ['1,800', '60', '200', '90', '', '', '0', '28', '25', '2,300'],
      },
    ],
    ...overrides,
  };
}
