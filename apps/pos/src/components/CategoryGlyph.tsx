/**
 * Small monoline glyphs so the menu doesn't read as one undifferentiated
 * list of text rows — every card in a category shows the same icon as its
 * section header, which is enough to group items visually without needing
 * a unique illustration per dish. Categories are manager-editable data, not
 * a fixed set, so this matches on keywords with a plate as the sane default
 * for anything that doesn't hit — a name like "Combo Specials" a manager
 * adds later still gets a reasonable icon. Also doubles as the fallback
 * shown on a food card before a real photo has been uploaded for it (see
 * MenuItemImage).
 */
export function CategoryGlyph({ name, className = "" }: { name: string; className?: string }) {
  const props = { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.9, className };
  const lower = name.toLowerCase();
  if (lower.includes("soup")) {
    return (
      <svg {...props}>
        <path d="M4 11h16a1 1 0 0 1 1 1 7 7 0 0 1-7 7H10a7 7 0 0 1-7-7 1 1 0 0 1 1-1Z" />
        <path d="M8 11c0-2 .5-3 1.5-4M12 11c0-2.5.5-4 2-5.5M16 11c0-1.8.4-2.8 1.3-4" />
      </svg>
    );
  }
  if (lower.includes("grill") || lower.includes("meat") || lower.includes("bbq")) {
    return (
      <svg {...props}>
        <path d="M8.5 3c-1.7 1.7-2.2 3.3-1.5 5 .5 1.2-.2 1.8-1 2.5C4.6 11.7 4 13.4 4 15a7 7 0 0 0 14 0c0-3-1.6-4.7-3-6-.3 1.3-1 2-2 2.3.4-2-.2-4-2-5.5-.3 1.4-1 2.2-2 2.7C8.7 7.7 8.7 5.3 8.5 3Z" />
      </svg>
    );
  }
  if (lower.includes("drink") || lower.includes("beverage") || lower.includes("juice")) {
    return (
      <svg {...props}>
        <path d="M7 8h10l-1 10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2L7 8Z" />
        <path d="M9 8V6a3 3 0 0 1 6 0v2" />
      </svg>
    );
  }
  return (
    <svg {...props}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M8 12h8M12 8v8" strokeWidth={1.4} opacity={0.55} />
      <path d="M17 9.5c0-2-1.3-3-3-3" />
    </svg>
  );
}
