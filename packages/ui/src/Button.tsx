import { forwardRef } from "react";
import type { ButtonHTMLAttributes } from "react";

export type ButtonVariant = "primary" | "secondary" | "accent" | "danger" | "ghost";

const variantClasses: Record<ButtonVariant, string> = {
  primary: "bg-sage-green text-white hover:brightness-95 focus-visible:ring-sage-green",
  secondary: "bg-soft-sage text-neutral-900 hover:brightness-95 focus-visible:ring-soft-sage",
  // Burgundy is reserved for sparing emphasis (totals/key numbers), never a
  // large fill (brand brief) — so unlike the other variants this is an
  // outline, not a solid background, even though it's still visually the
  // most "accented" option.
  accent: "border-2 border-burgundy bg-transparent text-burgundy hover:bg-burgundy/5 focus-visible:ring-burgundy",
  danger: "bg-red-600 text-white hover:brightness-95 focus-visible:ring-red-600",
  ghost: "bg-transparent text-neutral-800 hover:bg-black/5 focus-visible:ring-sage-green",
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
}

/**
 * Base touch-friendly button (min 44px target height per §27) shared by
 * the POS and website. Composition/layout stays app-specific — this only
 * owns the primitive so the two products don't visually converge (§46).
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  ({ variant = "primary", className = "", ...props }, ref) => {
    return (
      <button
        ref={ref}
        className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-full px-4 py-2 text-sm font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 ${variantClasses[variant]} ${className}`}
        {...props}
      />
    );
  }
);
Button.displayName = "Button";
