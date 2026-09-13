import type { PrintDocumentDto, PrintDocumentRow } from "@bit-bladi/types";
import logoUrl from "../assets/bit-bladi-logo.jpg";

/**
 * Print CSS: when a document is on screen and the page is printed (Ctrl+P
 * or the browser/app print command), ONLY the document prints — no
 * navigation, sidebar or buttons — at 80 mm thermal width.
 */
const PRINT_CSS = `
  @media print {
    @page { size: 80mm auto; margin: 0; }
    body * { visibility: hidden !important; }
    .thermal-document, .thermal-document * { visibility: visible !important; }
    .thermal-document {
      position: absolute !important;
      left: 0 !important;
      top: 0 !important;
      width: 80mm !important;
      max-width: none !important;
      margin: 0 !important;
      padding: 3mm 4mm !important;
      box-shadow: none !important;
      border: none !important;
      background: #fff !important;
    }
    .thermal-row { break-inside: avoid; page-break-inside: avoid; }
  }
`;

const MONO = '"Courier New", Courier, "Liberation Mono", monospace';

function Row({ row }: { row: PrintDocumentRow }) {
  switch (row.kind) {
    case "logo":
      return (
        <div className="thermal-row flex justify-center pb-2">
          <img src={logoUrl} alt="Bit Bladi" className="h-24 w-24 object-contain" />
        </div>
      );
    case "center":
      return (
        <p className="thermal-row text-center" style={{ fontWeight: row.bold ? 700 : 400, fontSize: row.large ? 16 : 12 }}>
          {row.text}
        </p>
      );
    case "pair":
      return (
        <div
          className="thermal-row flex justify-between gap-3"
          style={{ fontWeight: row.bold ? 700 : 400, fontSize: row.large ? 15 : 12 }}
        >
          <span>{row.label}</span>
          <span className="text-right">{row.value}</span>
        </div>
      );
    case "columns":
      // Item wraps inside its own column; Qty and Price/Notes never move.
      return (
        <div
          className="thermal-row grid gap-x-2"
          style={{ gridTemplateColumns: "minmax(0,1fr) 2.5rem 5.75rem", fontWeight: row.bold ? 700 : 400 }}
        >
          <span className="break-words">{row.item}</span>
          <span className="text-right">{row.qty}</span>
          <span className="text-right">{row.last}</span>
        </div>
      );
    case "note":
      return <p className="thermal-row pl-5 text-[11px]">{row.text}</p>;
    case "signature":
      // A real line to sign on, with whose signature it is underneath —
      // the same shape the thermal printer produces.
      return (
        <div className="thermal-row pt-4">
          <div className="border-b border-dotted border-black" style={{ maxWidth: "18rem" }} />
          <p className="pt-0.5 text-[11px]">{row.label}</p>
        </div>
      );
    case "divider":
      return <div className="thermal-row my-1.5 border-t border-dashed border-black" />;
    case "blank":
      return <div className="h-3" />;
  }
}

/**
 * A RECEIPT, BILL or KOT exactly as the 80 mm printer lays it out — drawn
 * from the same rows the server sends to the thermal printer, so what staff
 * see here is what comes out on paper. Narrow and monospaced on every
 * screen size; the print CSS above pins it to 80 mm on paper.
 */
export function ThermalDocument({ document }: { document: PrintDocumentDto }) {
  return (
    <>
      <style>{PRINT_CSS}</style>
      <div
        className="thermal-document mx-auto w-full max-w-[80mm] bg-white px-4 py-5 text-black shadow-md"
        style={{ fontFamily: MONO, fontSize: 12, lineHeight: 1.4 }}
        data-document={document.kind}
      >
        {document.rows.map((row, index) => (
          <Row key={index} row={row} />
        ))}
      </div>
    </>
  );
}
