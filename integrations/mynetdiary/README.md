# MyNetDiary importer

Reads the **Food Report PDF** that MyNetDiary's free plan can export, and turns
it into normalized intake records for the meal planner: one record per logged
food and one per day, with MyNetDiary's daily targets.

MyNetDiary has no public API for personal diary data, so a file you export
yourself is the supported route. The parsing runs on your device: the PDF is
never uploaded. Nothing here stores or asks for a MyNetDiary password.

## Getting the export

Export the Foods PDF report from MyNetDiary for the days you want (a week works
well). In the Android app it's under Diet Tools > PDF Reports. Then pick that
file in the meal planner's import screen.

## Using the module

```js
import { importMyNetDiaryPdf, loadPdfjsFromCdn } from './integrations/mynetdiary/index.js';

const pdfjs = await loadPdfjsFromCdn();                 // pdf.js loads only when needed
const result = await importMyNetDiaryPdf(await file.arrayBuffer(), { pdfjs, fileName: file.name });

if (result.ok) {
  // Show result.days / result.entries for review, then save them to the
  // signed-in person's private storage, setting ownerUserId and importBatchId.
} else {
  // result.errors says what went wrong, in plain words.
}
```

The module has no runtime dependencies and no build step. pdf.js is passed in,
so the same code runs in the browser and in Node.

## What comes out

```js
{
  ok: true,                 // false if anything failed a check; don't save then
  errors: [],               // reasons the import can't be trusted
  warnings: [],             // things worth showing, e.g. an unrecognized column
  batch: {
    source: 'mynetdiary', report: 'food', format: 'pdf',
    mappingVersion: 'mnd-food-report-pdf/1',
    fileName, period: { start, end },
    replaceRange: { start, end },  // delete this person's MyNetDiary data in this range before saving
    counts: { days, entries },
    columns: [{ label, key, known }],
    periodAverages: { energy_kcal, ... },
  },
  days: [{
    date: '2026-12-15', granularity: 'daily', source: 'mynetdiary',
    nutrients: { energy_kcal, fat_g, carbs_g, protein_g, sat_fat_g, trans_fat_g, fiber_g, added_sugars_g, sodium_mg },
    foodGrade: 'B', meals: { Breakfast: { nutrients, foodGrade }, ... },
    target: { energy_kcal, ... }, entryCount: 16, possiblyIncomplete: false,
  }],
  entries: [{
    date: '2026-12-15', meal: 'Breakfast', position: 0, granularity: 'item', source: 'mynetdiary',
    foodName: 'Turkey chili', brand: 'sample foods', description: 'Turkey chili by sample foods',
    amount: '1 cup', weight: { value: 240, unit: 'g', text: '240g' }, grams: 240,
    nutrients: { ...same keys as days... }, foodGrade: 'B+',
  }],
}
```

The app adds `ownerUserId` and `importBatchId` when it saves the records.

## Rules the importer follows

- **Missing is not zero.** An empty cell is stored as `null`. MyNetDiary itself
  counts it as zero in its totals.
- **Totals must match.** Parsed foods are added up and compared with
  MyNetDiary's meal and day totals, allowing for rounding. Any mismatch sets
  `ok: false`, so a misread file is never saved.
- **Re-imports replace, never duplicate.** `replaceRange` covers the whole
  report period. Days with nothing logged are left out of the PDF, so they are
  cleared too.
- **Years come from the title.** Day headers say only "TUESDAY, DEC 15". The year
  comes from the title's date range, including ranges across New Year.
- **Partly logged days are flagged.** `possiblyIncomplete` is true when the day's
  calories are under 40% of the calorie target, or under 500 kcal if there's no
  target. Trend reports should treat those days with care.
- **Logged and planned meals stay separate.** These records are what was
  actually logged. They never mix with planned meals.
- **Only the Food Report is read.** Other sections in the same PDF are skipped
  with a warning. Nutrient columns other than the known ones are kept under a
  derived key, such as `potassium_mg`, also with a warning.

## What the Food Report doesn't contain

Times of day, total sugars (only added sugars), vitamins and minerals (unless
added as columns in MyNetDiary), food IDs, weight, body measurements, exercise
and water.

## Privacy

Each person imports their own file while signed in as themselves. Their
records belong to that person only, and nobody else in the household can read
them. `.gitignore` blocks PDFs and spreadsheets here, because real exports are
personal health data and this repository is public.

## Tests

```sh
cd integrations/mynetdiary
npm test        # or: node --test test/*.test.js
```

The tests use made-up foods laid out like a real report
(`test/synthetic-report.js`). The parser was also checked locally against a
real one-week export, which is not committed.

If MyNetDiary changes the report layout, update `mapping.js`, bump
`MAPPING_VERSION`, and add a test for the new layout.
