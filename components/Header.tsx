import Link from "next/link";
import UserDropdown from "@/components/UserDropdown";
import { BrandMark } from "@/components/Logo";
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
 * The palette returns in Phase 2 over the transaction register, where it has
 * something real to search — `components/ui/command.tsx` and `cmdk` are kept for it.
 *
 * Quick add is the outlined square variant: the lime CTA is reserved for page heroes.
 */
const Header = ({ user }: { user: User }) => {
  return (
    <header className={styles.header}>
      {/* Mobile brand — the sidebar that normally carries it is hidden here. */}
      <Link href="/" className={styles.headerBrand} aria-label="stockMania home">
        <BrandMark variant="pop" />
      </Link>

      <div className={styles.headerActions}>
        <Link href="/" className={styles.homeLink} aria-label="Go to the home page">
          <Home className="h-4 w-4" aria-hidden="true" />
          <span className={styles.homeLinkText}>Home</span>
        </Link>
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
