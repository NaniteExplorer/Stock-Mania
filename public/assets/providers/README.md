# Provider logos

A place for **official** institution logos — a file from the bank's own press kit
or brand guidelines. It is empty on purpose.

## Why it is empty

It used to hold five hand-traced SVGs (Axis, HDFC, SBI, PNB, Jio Payments). A
curated asset outranks every remote source, so those approximations *displaced*
the real thing: Axis and HDFC both publish a usable favicon, and the app drew its
own two-triangle sketch over the top of it. SBI's was a 143-byte circle.

A logo is an identity claim. A near-miss is worse than no logo, because the
branded badge we fall back to is visibly ours and never pretends to be the bank's
mark. So the traces are gone rather than improved.

## How resolution works

`ProviderMark` requests one URL — `/api/logo/<id>` — resolved server-side and
cached for 7 days:

1. **Local asset** — `provider.logo` in `src/ui/providers.ts`, if set. Only ever
   an official file. Drop one here and point `logo` at it.
2. **Favicon** — Google (128px, rejected below 1500 bytes so a 16px stub does not
   pass as a logo) then DuckDuckGo.
3. **404** — the client draws the gradient badge: the provider's short name on its
   own brand colours.

Clearbit used to sit above the favicons. Its keyless logo API has been withdrawn
and the host refuses the connection, so it was costing every lookup a connect
timeout and returning nothing.

## Adding a real one

Drop `<id>.svg` here, then set `logo: "/assets/providers/<id>.svg"` on that
provider. Use the institution's published asset — if you find yourself drawing it,
the badge is the better answer.

## Files here (2026-12-11)

Owner decision: use each bank's real logo at full quality instead of 16px favicons.

Source: the logo file Wikidata records for the bank (property P154 / P8972), downloaded
from Wikimedia Commons, where every one used here is marked **Public domain**. The
shapes are untouched; only the bank's symbol was cut out of the wordmark, then set on a
256×256 white rounded tile so dark marks (UBS) stay visible on the dark theme.

axis, sbi, hdfc, icici, pnb, bandhan, canara, idfc-first, rbl, hsbc,
standard-chartered, ubs, deutsche, bank-of-america, wells-fargo — `<id>.png`.

Not covered (no symbol on Commons, or no Wikidata logo): Kotak, Bank of Baroda, Union,
Bank of India, Indian Bank, Central Bank, Yes, AU, Federal, IndusInd, Citi, JPMorgan,
DBS, Airtel, Paytm. These keep the favicon or the letter tile.

### Added 2026-12-11 (second batch)

Found by searching Wikimedia Commons directly; every file below is marked "Public domain" on its Commons page. Same treatment as above: symbol cropped where the logo has one, placed on a 256×256 white rounded tile, shapes and colours unchanged.

| File | Commons source | Treatment |
|---|---|---|
| union-bank.png | File:Union Bank of India Logo.svg | symbol only |
| yes-bank.png | File:Yes Bank SVG Logo.svg | full logo (no separate symbol) |
| citi.png | File:Citi logo March 2023.svg | full logo |
| jpmorgan.png | File:Chase logo 2007.svg | Chase octagon only |
| federal.png | File:Federal-Bank-Logo SVG.svg | wordmark, tagline dropped |
| au-small-finance.png | File:Aubank.svg | AU circle only, masked round |
| airtel-payments.png | File:Airtel Payments Bank logo.svg | airtel symbol only |

Still not covered (no public-domain file on Commons): Kotak, Bank of Baroda and Indian Bank (only CC BY-SA uploads, not used), Bank of India, Central Bank of India, IndusInd, DBS, Paytm. These keep the favicon or letter-tile fallback.
- `safegold.ico` — SafeGold's own published site icon (safegold.com/favicon.ico, 32px). Both favicon services miss it (Google returns an 822-byte stub, DuckDuckGo 404), 2026-12-13.

## Government schemes (2026-12-22)

- `epfo.png` — EPFO's own site icon (192px), from epfindia.gov.in's CDN. Google and DuckDuckGo return no favicon for EPFO's domains.
- `ppf-nsi.gif` — the National Savings Institute emblem from nsiindia.gov.in (the Ministry of Finance body behind PPF). No favicon service has one.
- India Post and NPS Trust resolve through the favicon services (`indiapost.gov.in`, `npstrust.org.in`).
