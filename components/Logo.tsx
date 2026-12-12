import { cn } from "@/lib/utils";
import { BRAND } from "@/branding/brand";
import pop from "@/ui/shell/shell.module.css";

/**
 * The one Kosh mark, "the notch" (plan: _architecture/requirements/kosh-rename.md):
 * white square tile with a K cut in and the top-right corner clipped in accent lime.
 * Colours come from the `--pop-*` tokens (`.popTokens`), so it renders correctly anywhere.
 * `app/icon.svg` is the same artwork as a static asset.
 */
export const Logo = ({ className }: { className?: string; variant?: "pop" }) => (
  <svg viewBox="0 0 32 32" className={cn(pop.popTokens, pop.mark, className)} role="img" aria-label={`${BRAND.name} logo`}>
    <path d="M0 0H23L32 9V32H0Z" className={pop.markTile} />
    <path d="M25 0H32V7Z" className={pop.markNotch} />
    <path
      d="M8 8V24M8 16L17 8M11 13L18 24"
      fill="none"
      className={pop.markTick}
      strokeWidth="3.2"
      strokeLinecap="square"
    />
  </svg>
);

/** Full brand lockup: mark + "Kosh" wordmark, optional caps subtitle. */
export const BrandMark = ({
  className,
  logoClassName,
  wordmarkClassName,
  subtitle,
}: {
  className?: string;
  logoClassName?: string;
  wordmarkClassName?: string;
  subtitle?: string;
  /** Kept for call-site compatibility; there is only one variant. */
  variant?: "pop";
}) => (
  <span className={cn(pop.popTokens, pop.brand, className)}>
    <Logo className={logoClassName} />
    <span>
      <span className={cn(pop.wordmark, wordmarkClassName)}>
        {BRAND.name}
      </span>
      {subtitle && <span className={pop.eyebrow}>{subtitle}</span>}
    </span>
  </span>
);

export default Logo;
