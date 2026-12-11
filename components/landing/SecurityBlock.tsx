import s from "./landing.module.css";

const POINTS = [
  ["i.", "No bank logins stored", "Statements are uploaded by you and parsed on our server, never scraped."],
  ["ii.", "Read-only by design", "Stockmania cannot move money, place orders or share your data."],
  ["iii.", "An audit trail for everything", "Every entry in your ledger keeps a record of where it came from."],
] as const;

export default function SecurityBlock() {
  return (
    <section id="security" className={s.section} aria-labelledby="security-title">
      <div className={`${s.w} ${s.sec}`}>
        <div>
          <div className={s.eb}>Security</div>
          <h2 id="security-title" className={s.h2}>
            your data isn&apos;t our business. <em>keeping it safe is.</em>
          </h2>
        </div>
        <ul>
          {POINTS.map(([k, title, body]) => (
            <li key={k}>
              <span aria-hidden="true">{k}</span>
              <div>
                <b>{title}</b>
                {body}
              </div>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
