import Link from "next/link";
import s from "./forms.module.css";

const FooterLink = ({ text, linkText, href }: FooterLinkProps) => {
  return (
    <p className={s.footer}>
      {text}{" "}
      <Link href={href} className={s.footerLink}>
        {linkText}
      </Link>
    </p>
  );
};

export default FooterLink;
