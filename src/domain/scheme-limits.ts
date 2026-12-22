/**
 * Statutory limits for PPF, EPF and NPS contributions — the one place they live.
 *
 * As of 2026-12-21. Each figure names its source and whether it was verified
 * against a primary source in the slice 3 research
 * (_architecture/requirements/deposits-entry-redesign.md, "Slice 3 research" §2).
 * Change a figure here and nowhere else.
 */
import { Money } from "@/core/money";

/**
 * PPF ceiling per financial year: ₹1,50,000.
 * Source: PPF Scheme 2019, MoF notification G.S.R. 915(E), 12-12-2019.
 * UNVERIFIED this session (recalled; India Post page 404). Matches long-standing repo constant.
 */
export const PPF_YEAR_MAX = Money.fromRupees("150000");

/**
 * PPF minimum per financial year: ₹500 (below it the account is discontinued).
 * Source: PPF Scheme 2019. UNVERIFIED this session.
 */
export const PPF_YEAR_MIN = Money.fromRupees("500");

/**
 * PPF deposits are in multiples of ₹50.
 * Source: PPF Scheme 2019. UNVERIFIED this session.
 */
export const PPF_MULTIPLE = Money.fromRupees("50");

/**
 * NPS Tier I minimum per financial year: ₹1,000 (account frozen if missed).
 * Source: PFRDA "All Citizen Model" page, pfrda.org.in (read via search snippet, 2026-12-21).
 */
export const NPS_TIER1_YEAR_MIN = Money.fromRupees("1000");

/**
 * EPF: interest on employee + VPF contributions above ₹2,50,000 a year is taxable
 * (₹5,00,000 where the employer does not contribute).
 * Source: Finance Act 2021, s.10(11)/(12) provisos. UNVERIFIED this session (recalled).
 */
export const EPF_TAXABLE_OWN_THRESHOLD = Money.fromRupees("250000");
