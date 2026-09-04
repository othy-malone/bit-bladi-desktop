import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Resolves relative to this file's own location so it works both under tsx
// (running straight from src/) and a production build (dist/), as long as
// the postbuild script has copied src/assets alongside the compiled JS.
export const LOGO_PATH = path.join(__dirname, "..", "assets", "bit-bladi-logo.jpg");

// Natural pixel dimensions of bit-bladi-logo.jpg — used to compute its
// scaled height below since pdfkit's `openImage` isn't in @types/pdfkit.
const LOGO_NATURAL_WIDTH = 844;
const LOGO_NATURAL_HEIGHT = 852;

/**
 * Draws the logo centered at the current cursor and advances doc.y past it.
 * pdfkit's `doc.image()` does not reliably advance the text cursor by the
 * image's rendered height on its own — without this, the following
 * `doc.text()` calls started drawing over the bottom of the logo instead of
 * below it.
 */
export function drawLogo(doc: PDFKit.PDFDocument, width = 60): void {
  const height = (width / LOGO_NATURAL_WIDTH) * LOGO_NATURAL_HEIGHT;
  const startY = doc.y;
  doc.image(LOGO_PATH, (doc.page.width - width) / 2, startY, { width });
  doc.x = doc.page.margins.left;
  doc.y = startY + height + 6;
}
