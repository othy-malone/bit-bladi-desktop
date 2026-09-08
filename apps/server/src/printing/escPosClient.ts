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
  blank?: boolean;
}

/** Flattens formatted lines to plain text — used for the human-readable diagnostic log line, and as the record of ticket content independent of how it's styled on paper. */
export function ticketLinesToPlainText(lines: TicketLine[]): string {
  return lines.map((line) => (line.blank ? "" : (line.text ?? ""))).join("\n");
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
  let currentDouble = false;

  for (const line of lines) {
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
    const doubleSize = line.doubleSize ?? false;
    if (doubleSize !== currentDouble) {
      chunks.push(doubleSize ? SIZE_DOUBLE : SIZE_NORMAL);
      currentDouble = doubleSize;
    }
    chunks.push(Buffer.from(`${line.text ?? ""}\n`, "utf-8"));
  }

  // Reset to defaults before feeding/cutting — some printers hold style
  // state across jobs, and the next ticket (of any type) should never
  // inherit this one's bold/center/double-size.
  if (currentBold) chunks.push(BOLD_OFF);
  if (currentDouble) chunks.push(SIZE_NORMAL);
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
  return Buffer.concat([INIT, Buffer.from(text, "utf-8"), Buffer.from("\n"), FEED_3_LINES, PARTIAL_CUT]);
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
  timeoutMs = 5000
): Promise<{ success: boolean; reason?: string }> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;

    function finish(result: { success: boolean; reason?: string }) {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    }

    socket.setTimeout(timeoutMs);

    socket.on("timeout", () => finish({ success: false, reason: `Timed out connecting to printer at ${ip}:${port}` }));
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
