import net from "node:net";

// ESC/POS control bytes — supported by essentially every network/thermal
// receipt printer (Epson TM-* and the many "generic 80mm ESC/POS clone"
// printers common in Kenya), since they all implement this same baseline
// command set on a raw TCP "JetDirect"-style socket (the reason
// Printer.port defaults to 9100, the standard raw-print port).
const ESC = 0x1b;
const GS = 0x1d;
const INIT = Buffer.from([ESC, 0x40]); // ESC @ — reset the printer to its power-on state
const FEED_3_LINES = Buffer.from([ESC, 0x64, 0x03]); // ESC d 3
const PARTIAL_CUT = Buffer.from([GS, 0x56, 0x01]); // GS V 1
const BOLD_ON = Buffer.from([ESC, 0x45, 0x01]); // ESC E 1
const BOLD_OFF = Buffer.from([ESC, 0x45, 0x00]); // ESC E 0
const ALIGN_LEFT = Buffer.from([ESC, 0x61, 0x00]); // ESC a 0
const ALIGN_CENTER = Buffer.from([ESC, 0x61, 0x01]); // ESC a 1
const SIZE_NORMAL = Buffer.from([GS, 0x21, 0x00]); // GS ! 0 — normal width/height
const SIZE_DOUBLE = Buffer.from([GS, 0x21, 0x11]); // GS ! 0x11 — double width + height
const SIZE_TALL = Buffer.from([GS, 0x21, 0x01]); // GS ! 0x01 — double height only, normal width

/**
 * One line of a formatted ticket — alignment/bold/size are real ESC/POS
 * printer commands (see buildFormattedTicketPayload), not manual text
 * padding, since this codebase doesn't assume a fixed character width for
 * any given printer/font (auto word-wrap is the printer's own job — see
 * that function's doc comment). `blank: true` renders as an empty line
 * (spacing) and ignores every other field.
 */
export interface TicketLine {
  text?: string;
  align?: "left" | "center";
  bold?: boolean;
  doubleSize?: boolean;
  /**
   * Double height, normal width — "slightly larger" without changing how
   * many characters fit on the line, so a column-aligned line (the
   * receipt's TOTAL) stays aligned. Ignored when doubleSize is set.
   */
  tall?: boolean;
  blank?: boolean;
  /**
   * A ready-built raster image command (see rasterImageCommand) printed in
   * place of text — the logo. `text` is then only used for the log line.
   */
  raster?: Buffer;
}

/**
 * ESC/POS "GS v 0" raster bit image — the standard way to print a picture
 * on thermal printers (Epson TM-* and the XP-80 class of clones). `bits` is
 * row-major, bit 7 = leftmost dot, 1 = black. Sent in bands of `bandRows`
 * so no single command overflows a cheap printer's input buffer.
 */
export function rasterImageCommand(widthBytes: number, height: number, bits: Buffer, bandRows = 128): Buffer {
  if (bits.length !== widthBytes * height) {
    throw new Error(`Raster is ${bits.length} bytes, expected ${widthBytes} × ${height}`);
  }
  const chunks: Buffer[] = [];
  for (let top = 0; top < height; top += bandRows) {
    const rows = Math.min(bandRows, height - top);
    chunks.push(
      Buffer.from([GS, 0x76, 0x30, 0x00, widthBytes & 0xff, (widthBytes >> 8) & 0xff, rows & 0xff, (rows >> 8) & 0xff]),
      bits.subarray(top * widthBytes, (top + rows) * widthBytes)
    );
  }
  return Buffer.concat(chunks);
}

/**
 * Typographic punctuation the printer cannot render, mapped to the plain
 * ASCII it stands for.
 *
 * Ticket text is sent as raw UTF-8 with no code-page command (see
 * buildTicketPayload) — most ESC/POS printers then read each byte in
 * whatever code page they happen to be set to, so one em dash
 * (U+2014 = E2 80 94) prints as three unrelated glyphs. On a printer
 * defaulting to a CJK page, as this restaurant's XP-80 does, that reads as
 * a burst of Chinese characters in the middle of an English ticket.
 *
 * Deliberately only the Latin punctuation that HAS an exact ASCII
 * equivalent. Everything else — notably the Arabic line in the receipt
 * header — is left exactly as it is: rendering that properly needs a
 * printer-specific code-page command this codebase has no way to choose,
 * and it is a known, accepted limitation rather than something to silently
 * strip.
 */
// Written as escapes rather than the characters themselves: the whole
// point is that these are invisible or easily confused on screen, which
// is how one of them got into a printed document in the first place.
const ASCII_PUNCTUATION: [RegExp, string][] = [
  [/[\u2010-\u2015]/g, "-"], // hyphen, non-breaking hyphen, figure/en/em dash, horizontal bar
  [/[\u2018\u2019\u201A\u201B]/g, "'"], // curly single quotes
  [/[\u201C\u201D\u201E\u201F]/g, '"'], // curly double quotes
  [/\u2026/g, "..."], // ellipsis
  [/[\u00A0\u2007\u202F]/g, " "], // non-breaking and narrow spaces
  [/[\u2022\u00B7]/g, "*"], // bullet, middle dot
  [/\u00D7/g, "x"], // multiplication sign
  [/\u00BD/g, "1/2"],
  [/\u00BC/g, "1/4"],
  [/\u00BE/g, "3/4"],
];

/**
 * Applied where text becomes bytes, so no document — and no manager typing
 * a reason with a curly apostrophe — can reintroduce the problem.
 */
export function toPrintableText(text: string): string {
  return ASCII_PUNCTUATION.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), text);
}

/** Flattens formatted lines to plain text — used for the human-readable diagnostic log line, and as the record of ticket content independent of how it's styled on paper. */
export function ticketLinesToPlainText(lines: TicketLine[]): string {
  return lines.map((line) => (line.blank ? "" : toPrintableText(line.text ?? ""))).join("\n");
}

/**
 * Builds a ticket payload from structured lines instead of a single plain
 * string — real bold/center/double-size ESC/POS commands per line, rather
 * than the generic buildTicketPayload's plain-text-only wrapper below.
 * Deliberately does not pad or wrap text to a fixed column count itself:
 * every real ESC/POS printer auto-wraps at its own physical/configured
 * width, and guessing that width wrong here would be worse than leaving it
 * to the printer (see buildTicketPayload's doc comment for the same
 * reasoning applied to receipts/shift reports, which stay on the simpler
 * plain-string path since they don't need per-line styling).
 */
export function buildFormattedTicketPayload(lines: TicketLine[]): Buffer {
  const chunks: Buffer[] = [INIT];
  let currentAlign: "left" | "center" = "left";
  let currentBold = false;
  let currentSize: "normal" | "double" | "tall" = "normal";

  for (const line of lines) {
    if (line.raster) {
      // Pictures carry their own position (the logo is pre-centred on a
      // full-width row), and the printer advances past them by itself.
      chunks.push(line.raster);
      continue;
    }
    if (line.blank) {
      chunks.push(Buffer.from("\n"));
      continue;
    }
    const align = line.align ?? "left";
    if (align !== currentAlign) {
      chunks.push(align === "center" ? ALIGN_CENTER : ALIGN_LEFT);
      currentAlign = align;
    }
    const bold = line.bold ?? false;
    if (bold !== currentBold) {
      chunks.push(bold ? BOLD_ON : BOLD_OFF);
      currentBold = bold;
    }
    const size = line.doubleSize ? "double" : line.tall ? "tall" : "normal";
    if (size !== currentSize) {
      chunks.push(size === "double" ? SIZE_DOUBLE : size === "tall" ? SIZE_TALL : SIZE_NORMAL);
      currentSize = size;
    }
    chunks.push(Buffer.from(`${toPrintableText(line.text ?? "")}\n`, "utf-8"));
  }

  // Reset to defaults before feeding/cutting — some printers hold style
  // state across jobs, and the next ticket (of any type) should never
  // inherit this one's bold/center/double-size.
  if (currentBold) chunks.push(BOLD_OFF);
  if (currentSize !== "normal") chunks.push(SIZE_NORMAL);
  if (currentAlign !== "left") chunks.push(ALIGN_LEFT);
  chunks.push(FEED_3_LINES, PARTIAL_CUT);
  return Buffer.concat(chunks);
}

/**
 * Builds the raw byte payload for one ticket. Plain UTF-8 text — most
 * ESC/POS-compatible network printers sold today render UTF-8 well enough
 * for Latin text and digits; genuinely unsupported glyphs (e.g. the "بت
 * بلدي" Arabic line in the receipt header) print as blanks/boxes on
 * printers with no Arabic font rather than failing the job outright. There
 * is no universal ESC/POS command to guarantee Arabic shaping/rendering —
 * that would require a printer-specific codepage command this codebase has
 * no way to know in advance, so this is a known, accepted limitation rather
 * than something worth chasing per-printer here.
 */
export function buildTicketPayload(text: string): Buffer {
  return Buffer.concat([
    INIT,
    Buffer.from(toPrintableText(text), "utf-8"),
    Buffer.from("\n"),
    FEED_3_LINES,
    PARTIAL_CUT,
  ]);
}

/**
 * Real network print — replaces the earlier logger.info stand-in (§ swap
 * for a real ESC/POS socket write, as the code used to say). Opens a raw
 * TCP connection to the printer's ip:port, writes the payload, and waits
 * for the OS to confirm the bytes were handed off before closing — most
 * cheap network thermal printers don't send any application-level ack, so
 * "the socket write finished and the printer didn't reset the connection"
 * is the most this can honestly confirm; it can't guarantee paper actually
 * came out.
 */
export function sendToNetworkPrinter(
  ip: string,
  port: number,
  payload: Buffer,
  timeoutMs = 5000,
  // Only tests pass their own socket (one that never connects, say), so the
  // timeout can be proven without depending on the machine's real network.
  createSocket: () => net.Socket = () => new net.Socket()
): Promise<{ success: boolean; reason?: string }> {
  return new Promise((resolve) => {
    const socket = createSocket();
    let settled = false;

    // One deadline for the whole job — connecting, writing, the printer
    // taking the bytes — so an unreachable or stuck printer can never hang
    // the request that asked for the print.
    const deadline = setTimeout(
      () => finish({ success: false, reason: `Timed out connecting to printer at ${ip}:${port}` }),
      timeoutMs
    );

    function finish(result: { success: boolean; reason?: string }) {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      socket.destroy();
      resolve(result);
    }

    socket.on("error", (err) => finish({ success: false, reason: err.message }));

    socket.connect(port, ip, () => {
      socket.write(payload, (err) => {
        if (err) {
          finish({ success: false, reason: err.message });
          return;
        }
        socket.end();
        finish({ success: true });
      });
    });
  });
}
