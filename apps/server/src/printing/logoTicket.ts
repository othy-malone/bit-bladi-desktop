import { rasterImageCommand, type TicketLine } from "./escPosClient.js";
import { LOGO_RASTER_BASE64, LOGO_RASTER_HEIGHT, LOGO_RASTER_WIDTH_BYTES } from "./logoRaster.js";

/**
 * The Bit Bladi logo as one printable ticket line. It goes on every
 * customer/business ticket — the receipt, the waiter's pre-payment bill,
 * the shift report — and deliberately never on the KOT, which is a
 * kitchen working slip (speed and paper matter there, branding doesn't).
 *
 * The bitmap is generated from the logo JPG by scripts/generate-escpos-logo.ps1.
 */
export const LOGO_TICKET_LINE: TicketLine = {
  text: "[BIT BLADI logo]",
  raster: rasterImageCommand(
    LOGO_RASTER_WIDTH_BYTES,
    LOGO_RASTER_HEIGHT,
    Buffer.from(LOGO_RASTER_BASE64, "base64")
  ),
};
