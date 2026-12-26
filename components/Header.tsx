import type { ReactNode } from "react";
import Link from "next/link";
import UserDropdown from "@/components/UserDropdown";
import { BrandMark } from "@/components/Logo";
import AmountPrivacy from "@/components/AmountPrivacy";
import QuickSearch from "@/components/QuickSearch";
import { User } from "better-auth";
import { Home, Plus } from "lucide-react";
import styles from "@/ui/shell/shell.module.css";

/**
 * The app header (CRED NeoPOP shell — _architecture/requirements/app-shell-cred.md).
 *
 * v1 also carried a command-palette search, a "Live connections" status pill and
 * a notifications bell. All three are gone rather than disabled: the search
 * queried the deleted `stocks` feature, there are no live connections in v2 (all
 * data is entered or imported), and the bell was never wired to anything. A dead
 * affordance is worse than an absent one.
 *
 * Search is back as `QuickSearch`, over pages only (DESIGN D6). `AmountPrivacy` masks
 * amounts on screen; the layout passes the remembered choice.
 *
 * `sync` is the Wallet sync slot, filled by the signed-in layout.
 *
 * Quick add is the outlined square variant: the lime CTA is reserved for page heroes.
 */
const Header = ({ user, sync, amountsHidden = false }: { user: User; sync?: ReactNode; amountsHidden?: boolean }) => {
  return (
    <header className={styles.header}>
      {/* Mobile brand — the sidebar that normally carries it is hidden here. */}
      <Link href="/" className={styles.headerBrand} aria-label="Kosh home">
        <BrandMark variant="pop" />
      </Link>

      <div className={styles.headerActions}>
        <Link href="/" className={styles.homeLink} aria-label="Go to the home page">
          <Home className="h-4 w-4" aria-hidden="true" />
          <span className={styles.homeLinkText}>Home</span>
        </Link>
        <QuickSearch />
        <AmountPrivacy initialHidden={amountsHidden} />
        {sync}
        <Link href="/accounts" className={styles.quickAdd}>
          <Plus className="h-4 w-4" aria-hidden="true" />
          Quick add
        </Link>
        <UserDropdown user={user} />
      </div>
    </header>
  );
};

export default Header;
