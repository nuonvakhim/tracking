import { categoryIds } from "./categories";
import type { Currency, TxType } from "./types";

export type QuickEntry = {
  type: TxType;
  amount: number;
  /** null when the message doesn't say; use the user's display currency. */
  currency: Currency | null;
  /** null when no word matches a category. */
  category: string | null;
  note: string | null;
};

export type QuickEntryError = "no-amount" | "many-amounts" | "bad-amount" | "long-note";

const MAX_NOTE = 200;

/** One whole word: optional sign, optional $, number, optional "k", optional currency. */
const AMOUNT_RE =
  /^([+\-−])?(\$|៛)?((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(k)?(\$|usd|dollars?|៛|r|khr|riels?)?$/i;

/** Everyday words for each category, on top of the category ids themselves. */
const KEYWORDS: Record<TxType, Record<string, string[]>> = {
  expense: {
    food: ["breakfast", "lunch", "dinner", "snack", "snacks", "rice", "noodle", "noodles", "restaurant", "grocery", "groceries"],
    coffee: ["cafe", "café", "latte", "tea"],
    transport: ["taxi","tada", "grab", "passapp", "tuktuk", "tuk-tuk", "bus", "parking"],
    fuel: ["refill", "gas", "gasoline", "petrol", "diesel", "សាំង", "ចាក់សាំង"],
    shopping: ["clothes", "shirt", "shoes"],
    bills: ["bill", "rent", "electricity", "internet", "wifi"],
    health: ["medicine", "doctor", "pharmacy", "hospital", "dentist", "gym"],
    fun: ["movie", "movies", "cinema", "game", "games", "party", "karaoke", "beer"],
    education: ["school", "book", "books", "course", "tuition"],
    family: ["kids", "mom", "dad", "parents"],
  },
  income: {
    salary: ["wage", "wages", "payday"],
    other: ["income"],
  },
};

/** Words that mean income even without a leading "+". "gift" isn't one: it's often a purchase. */
const INCOME_WORDS = new Set(["salary", "wage", "wages", "payday", "bonus", "freelance", "income"]);

/**
 * Parses a chat message such as "5 coffee", "lunch 12000r" or "+500 salary".
 * Expense unless it starts the amount with "+" or uses an income word. With
 * several numbers, the one marked with a currency or sign is the amount; if
 * that doesn't settle it, returns an error rather than guessing.
 */
export function parseQuickEntry(message: string): QuickEntry | { error: QuickEntryError } {
  const words = message
    // Join amounts written apart from their sign or currency: "5000 riel", "$ 5", "+ 500".
    .replace(/(\dk?)\s+(?=(?:\$|usd|dollars?|៛|r|khr|riels?)(?:\s|$))/gi, "$1")
    .replace(/(^|\s)([+\-−]?[$៛]|[+\-−])\s+(?=[$៛]?\d)/g, "$1$2")
    .split(/\s+/)
    .filter(Boolean);

  const amounts = words.flatMap((word, index) => {
    const match = AMOUNT_RE.exec(word);
    if (!match) return [];
    const [, sign, before, digits, thousand, after] = match;
    return [{ index, sign, unit: before ?? after, digits, thousand }];
  });
  if (amounts.length === 0) return { error: "no-amount" };
  const marked = amounts.filter((a) => a.sign || a.unit);
  const chosen = amounts.length === 1 ? amounts : marked;
  if (chosen.length !== 1) return { error: "many-amounts" };

  const { index, sign, unit, digits, thousand } = chosen[0];
  const value = Number(digits.replaceAll(",", "")) * (thousand ? 1000 : 1);
  const amount = Math.round(value * 100) / 100;
  if (!(amount > 0) || amount >= 1e12) return { error: "bad-amount" };

  const rest = words.filter((_, i) => i !== index);
  const note = rest.join(" ");
  if (note.length > MAX_NOTE) return { error: "long-note" };

  const plain = rest.map((w) => w.toLowerCase().replace(/^[^\p{L}]+|[^\p{L}\p{M}]+$/gu, ""));
  const isIncome = sign === "+" || (!sign && plain.some((w) => INCOME_WORDS.has(w)));
  const type: TxType = isIncome ? "income" : "expense";
  const category = matchCategory(type, plain);

  return {
    type,
    amount,
    currency: unit ? (/^(\$|usd|dollar)/i.test(unit) ? "USD" : "KHR") : null,
    category,
    // "5 coffee" needs no note repeating its category.
    note: note && note.toLowerCase() !== category ? note : null,
  };
}

/** The category of the first word that names one. */
function matchCategory(type: TxType, words: string[]): string | null {
  const ids = categoryIds(type);
  for (const word of words) {
    const id = ids.find((c) => c === word || KEYWORDS[type][c]?.includes(word));
    if (id) return id;
  }
  return null;
}
