import { useEffect, useState } from "react";
import { useAuth } from "../lib/AuthContext";
import { fetchMenuItemImageBlobUrl } from "../lib/receiptPdf";
import { CategoryGlyph } from "./CategoryGlyph";

/**
 * A menu item's photo where one's been uploaded, the category glyph
 * otherwise — used both on the order-taking food cards and in Menu
 * Management's own thumbnail. Fetches lazily (only when `imageUrl` is set,
 * so an item with no photo never even attempts a request) through the same
 * offline-safe blob-fetch path everything else binary in this app uses, and
 * revokes its own blob URL on cleanup so switching between many items on
 * the order screen doesn't leak memory.
 */
export function MenuItemImage({
  imageUrl,
  categoryName,
  alt,
  className = "",
  iconClassName = "text-sage-green",
}: {
  imageUrl: string | null;
  categoryName: string;
  alt: string;
  className?: string;
  iconClassName?: string;
}) {
  const { accessToken } = useAuth();
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
    if (!imageUrl || !accessToken) {
      setBlobUrl(null);
      return;
    }
    let cancelled = false;
    let objectUrl: string | null = null;
    fetchMenuItemImageBlobUrl(imageUrl, accessToken)
      .then((url) => {
        if (cancelled) {
          URL.revokeObjectURL(url);
          return;
        }
        objectUrl = url;
        setBlobUrl(url);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [imageUrl, accessToken]);

  if (imageUrl && blobUrl && !failed) {
    return <img src={blobUrl} alt={alt} className={className} />;
  }

  return (
    <div className={`flex items-center justify-center ${className}`}>
      <CategoryGlyph name={categoryName} className={iconClassName} />
    </div>
  );
}
