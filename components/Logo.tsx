import { cn } from "@/lib/utils";
import { BRAND } from "@/branding/brand";
import pop from "@/ui/shell/shell.module.css";

/**
 * The one stockMania mark (plan: _architecture/requirements/cred-auth-404-logo.md):
 * square accent tile with a 3px hard edge and a dark square-cap tick. Colours come
 * from the `--pop-*` tokens (`.popTokens`), so it renders correctly anywhere.
 * `app/icon.svg` is the same artwork as a static asset.
 */
export const Logo = ({ className }: { className?: string; variant?: "pop" }) => (
  <svg viewBox="0 0 32 32" className={cn(pop.popTokens, pop.mark, className)} role="img" aria-label={`${BRAND.name} logo`}>
    <path
      d="M7 20 L13 15 L17 18 L25 10"
      fill="none"
      className={pop.markTick}
      strokeWidth="2.2"
      strokeLinecap="square"
      strokeLinejoin="miter"
    />
  </svg>
);

/** Full brand lockup: mark + "stock" / serif "Mania" wordmark, optional caps subtitle. */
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
        stock<span className={pop.wordmarkSerif}>Mania</span>
      </span>
      {subtitle && <span className={pop.eyebrow}>{subtitle}</span>}
    </span>
  </span>
);

export default Logo;
