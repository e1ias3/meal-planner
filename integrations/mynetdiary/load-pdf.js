// Reads positioned text from a PDF with pdf.js. pdf.js is passed in by the
// caller, so this module has no dependencies and works in the browser and in
// Node. Everything happens on the device: the file is never uploaded.

export const PDFJS_VERSION = '4.10.38';

// Browser helper: load pdf.js from a CDN only when someone imports a file.
export async function loadPdfjsFromCdn(version = PDFJS_VERSION) {
  const base = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${version}/build`;
  const pdfjs = await import(`${base}/pdf.min.mjs`);
  pdfjs.GlobalWorkerOptions.workerSrc = `${base}/pdf.worker.min.mjs`;
  return pdfjs;
}

export async function readPdfTextItems(data, { pdfjs }) {
  if (!pdfjs) throw new Error('readPdfTextItems needs pdf.js passed as { pdfjs }.');
  // A plain Uint8Array (pdf.js refuses Node Buffers).
  const bytes = ArrayBuffer.isView(data)
    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    : new Uint8Array(data);
  // Only text positions are needed, so font warnings are silenced.
  const verbosity = pdfjs.VerbosityLevel ? pdfjs.VerbosityLevel.ERRORS : 0;
  const doc = await pdfjs.getDocument({ data: bytes, isEvalSupported: false, verbosity }).promise;
  try {
    const pages = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      pages.push({
        items: content.items
          .filter((it) => typeof it.str === 'string' && it.str.trim())
          .map((it) => ({
            str: it.str,
            x: it.transform[4],
            y: it.transform[5],
            w: it.width,
            rotated: Math.abs(it.transform[1]) > 1e-6 || Math.abs(it.transform[2]) > 1e-6,
          })),
      });
    }
    return pages;
  } finally {
    await doc.destroy();
  }
}
