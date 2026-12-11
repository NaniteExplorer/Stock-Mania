import { BrandMark } from "@/components/Logo";
import s from "@/ui/states/states.module.css";

/**
 * Full-screen state shown when core infrastructure (the database) is
 * unreachable. Rendered by the app shell instead of bouncing users to
 * sign-in during an outage.
 */
const ServiceUnavailable = () => (
  <div className={s.screen}>
    <BrandMark />
    <span className={s.eyebrow}>Service unavailable</span>
    <h1 className={s.title}>We&apos;ll be right back</h1>
    <p className={s.body}>
      We can&apos;t reach our servers right now. Your data is safe — please try again in a moment.
    </p>
    <a href="" className={s.cta}>Retry</a>
  </div>
);

export default ServiceUnavailable;
