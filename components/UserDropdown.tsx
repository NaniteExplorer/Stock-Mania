"use client";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Home, LogOut, Settings, ShieldCheck, UserRound } from "lucide-react";
import { User } from "better-auth";
import { signOut } from "@/infra/auth/actions";
import styles from "@/ui/shell/shell.module.css";

const UserDropdown = ({ user }: { user: User }) => {
  const router = useRouter();

  const handleSignOut = async () => {
    await signOut();
    router.push("/sign-in");
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" className={styles.userTrigger} aria-label={`Account menu for ${user.name ?? "user"}`}>
          <Avatar className={styles.avatar}>
            {user.image && <AvatarImage className={styles.avatarImage} src={user.image} alt={user.name ?? "User"} />}
            <AvatarFallback className={styles.avatarFallback}>
              {user.name?.[0]?.toUpperCase() ?? "U"}
            </AvatarFallback>
          </Avatar>
          <span className={styles.userName}>{user.name}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className={`w-72 ${styles.menuPanel}`}>
        <DropdownMenuLabel>
          <div className={`relative flex items-center gap-3 p-3 ${styles.menuHead}`}>
            <Avatar className="h-10 w-10">
              {user.image && <AvatarImage src={user.image} alt={user.name ?? "User"} />}
              <AvatarFallback className="bg-brand-500 text-sm font-bold text-white">
                {user.name?.[0]?.toUpperCase() ?? "U"}
              </AvatarFallback>
            </Avatar>
            <div className="flex min-w-0 flex-col">
              <span className={`truncate text-sm font-semibold ${styles.menuName}`}>
                {user.name}
              </span>
              <span className={`truncate text-xs ${styles.menuEmail}`}>{user.email}</span>
            </div>
          </div>
        </DropdownMenuLabel>
        <DropdownMenuSeparator className={styles.menuSep} />
        <DropdownMenuItem asChild className={`text-sm font-medium ${styles.menuItem}`}>
          <Link href="/">
            <Home className="mr-2 h-4 w-4" />
            Home
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild className={`text-sm font-medium ${styles.menuItem}`}>
          <Link href="/dashboard">
            <UserRound className="mr-2 h-4 w-4" />
            Net worth overview
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild className={`text-sm font-medium ${styles.menuItem}`}>
          <Link href="/settings">
            <ShieldCheck className="mr-2 h-4 w-4" />
            Security &amp; brokers
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild className={`text-sm font-medium ${styles.menuItem}`}>
          <Link href="/settings">
            <Settings className="mr-2 h-4 w-4" />
            Preferences
          </Link>
        </DropdownMenuItem>
        <DropdownMenuSeparator className={styles.menuSep} />
        <DropdownMenuItem
          onClick={handleSignOut}
          className={`cursor-pointer text-sm font-medium ${styles.menuItem} ${styles.menuDanger}`}
        >
          <LogOut className="mr-2 h-4 w-4" />
          Logout
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

export default UserDropdown;
