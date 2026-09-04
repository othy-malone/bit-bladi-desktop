import { useCallback, useState } from "react";

export interface PdfPreviewState {
  url: string;
  title: string;
}

/**
 * Shared state for showing a fetched PDF in <PdfPreviewOverlay> — an
 * in-page overlay, not a route change or popup window, so whatever local
 * state the calling screen has (e.g. TableOrderPage's unsent cart) is never
 * unmounted while the preview is open (§ global navigation fix).
 */
export function usePdfPreview() {
  const [preview, setPreview] = useState<PdfPreviewState | null>(null);

  const open = useCallback((url: string, title: string) => {
    setPreview({ url, title });
  }, []);

  const close = useCallback(() => {
    setPreview((current) => {
      if (current) URL.revokeObjectURL(current.url);
      return null;
    });
  }, []);

  return { preview, open, close };
}
