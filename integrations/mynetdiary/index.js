// MyNetDiary Food Report importer.
//
//   import { importMyNetDiaryPdf, loadPdfjsFromCdn } from './integrations/mynetdiary/index.js';
//   const pdfjs = await loadPdfjsFromCdn();
//   const result = await importMyNetDiaryPdf(await file.arrayBuffer(), { pdfjs, fileName: file.name });
//   if (result.ok) { /* show result for review, then save to the person's private storage */ }

import { readPdfTextItems } from './load-pdf.js';
import { pagesToTable, ReportFormatError } from './pdf-rows.js';
import { parseFoodReport } from './parse.js';

export { loadPdfjsFromCdn, readPdfTextItems, PDFJS_VERSION } from './load-pdf.js';
export { pagesToTable, ReportFormatError } from './pdf-rows.js';
export { parseFoodReport } from './parse.js';
export { MAPPING_VERSION } from './mapping.js';

export async function importMyNetDiaryPdf(data, { pdfjs, fileName = null } = {}) {
  let pages;
  try {
    pages = await readPdfTextItems(data, { pdfjs });
  } catch (err) {
    return failure(`The file could not be read as a PDF (${err.name || 'error'}).`, fileName);
  }
  try {
    return parseFoodReport(pagesToTable(pages), { fileName });
  } catch (err) {
    if (err instanceof ReportFormatError) return failure(err.message, fileName);
    throw err;
  }
}

function failure(message, fileName) {
  return { ok: false, errors: [message], warnings: [], batch: { source: 'mynetdiary', fileName }, days: [], entries: [] };
}
