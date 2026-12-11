import s from "./landing.module.css";

const FEATURES = [
  ["i.", "Bank statements, parsed", "Upload a PDF or CSV. Transactions land in your ledger, sorted by keywords you choose."],
  ["ii.", "Every asset, one ledger", "Stocks, ETFs, mutual funds, ESOPs, property and cash, on the same books."],
  ["iii.", "Returns, honestly", "XIRR and realised and unrealised gains, worked out from your own transactions."],
] as const;

export default function FeatureList() {
  return (
    <section id="features" className={s.section} aria-labelledby="features-title">
      <div className={s.w}>
        <div className={s.sh}>
          <div>
            <div className={s.eb}>What it does</div>
            <h2 id="features-title" className={s.h2}>
              made for people who <em>read their own statements.</em>
            </h2>
          </div>
        </div>
        <ul className={s.feat}>
          {FEATURES.map(([k, title, body]) => (
            <li key={k}>
              <div className={s.k} aria-hidden="true">
                {k}
              </div>
              <h3>{title}</h3>
              <p>{body}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
