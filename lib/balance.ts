import { convert } from "./format";
import { CURRENCIES, type Currency, type Summary } from "./types";

/** All-time balance in `currency`: income − expenses − money in savings. */
export function balanceOf(
  summary: Summary,
  currency: Currency,
  khrPerUsd: number,
): { available: number; saved: number } {
  let available = 0;
  let saved = 0;
  for (const c of CURRENCIES) {
    const t = summary[c];
    available += convert(t.income - t.expense - t.saved, c, currency, khrPerUsd);
    saved += convert(t.saved, c, currency, khrPerUsd);
  }
  return { available, saved };
}
