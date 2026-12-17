// Column mapping for the MyNetDiary "Food Report" PDF export.
// Bump MAPPING_VERSION whenever the mapping or parsing rules change, so an
// import batch records which rules produced it.

export const MAPPING_VERSION = 'mnd-food-report-pdf/1';

// Header label (as printed in the report) -> normalized nutrient key.
// Only labels seen in a real export are listed. Any other "<Name>, <unit>"
// column is kept under a derived key (see columnKey) and reported as a warning.
export const KNOWN_COLUMNS = {
  'Calories': 'energy_kcal',
  'Total Fat, g': 'fat_g',
  'Carbs, g': 'carbs_g',
  'Protein, g': 'protein_g',
  'Fd. Grade': 'food_grade',
  'Sat. Fat, g': 'sat_fat_g',
  'Trans Fat, g': 'trans_fat_g',
  'Fiber, g': 'fiber_g',
  'Add. Sugars, g': 'added_sugars_g',
  'Sodium, mg': 'sodium_mg',
};

export const GRADE_KEY = 'food_grade';

export function columnKey(label) {
  const clean = label.replace(/\s+/g, ' ').trim();
  if (KNOWN_COLUMNS[clean]) return { key: KNOWN_COLUMNS[clean], known: true };
  const m = clean.match(/^(.*?),\s*([a-zµ]+)$/i);
  const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  if (m) return { key: `${slug(m[1])}_${slug(m[2])}`, known: false };
  return { key: slug(clean), known: false };
}

export const DAY_HEADER = /^(MONDAY|TUESDAY|WEDNESDAY|THURSDAY|FRIDAY|SATURDAY|SUNDAY),\s+([A-Z]{3})\s+(\d{1,2})$/;
export const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
export const TITLE = /from\s+(\d{1,2})\/(\d{1,2})\/(\d{2,4})\s+to\s+(\d{1,2})\/(\d{1,2})\/(\d{2,4})/i;
export const FOOD_REPORT_TITLE = /^MyNetDiary Food Report$/i;
export const OTHER_REPORT_TITLE = /^MyNetDiary .*Report$/i;
export const GRADE = /^[A-F][+-]?$/;

export const ROW_LABELS = {
  averages: /^Averages over the period$/i,
  dayTotal: /^Day total$/i,
  target: /^Target$/i,
  left: /^Left$/i,
  percent: /^% of My Target$/i,
};
