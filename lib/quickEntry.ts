import { categoryIds } from "./categories";
import { shiftDay } from "./format";
import type { Currency, TxType } from "./types";

export type QuickEntry = {
  type: TxType;
  amount: number;
  /** null when the message doesn't say and it could be either; use the user's display currency. */
  currency: Currency | null;
  /** null when no word matches a category. */
  category: string | null;
  note: string | null;
  /** YYYY-MM-DD; today when the message doesn't say. */
  occurred_on: string;
};

export type QuickEntryError = "no-amount" | "many-amounts" | "bad-amount" | "long-note" | "bad-date";

const MAX_NOTE = 200;

/** Nothing costs less than this in riel, so a smaller amount must be dollars. */
const MIN_RIEL = 100;

/** A date without a year must be this recent; anything older needs the year. */
const MAX_DAYS_WITHOUT_YEAR = 31;

/** 21/12, 21/12/26 or 21/12/2026 (day first). A leading dash is just punctuation. */
const DATE_RE = /^[-−]?(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?[,.]?$/;
const ISO_DATE_RE = /^[-−]?(\d{4})-(\d{2})-(\d{2})[,.]?$/;
const YESTERDAY_WORDS = ["yesterday", "ម្សិលមិញ"];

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
 *
 * "yesterday", "21/12" or "21/12/2026" saves to that day instead of `today`
 * (the user's local date, YYYY-MM-DD).
 */
export function parseQuickEntry(
  message: string,
  today: string,
): QuickEntry | { error: QuickEntryError } {
  const allWords = message
    // Join amounts written apart from their sign or currency: "5000 riel", "$ 5", "+ 500".
    .replace(/(\dk?)\s+(?=(?:\$|usd|dollars?|៛|r|khr|riels?)(?:\s|$))/gi, "$1")
    .replace(/(^|\s)([+\-−]?[$៛]|[+\-−])\s+(?=[$៛]?\d)/g, "$1$2")
    .split(/\s+/)
    .filter(Boolean);

  const dates = allWords.map((word) => parseDay(word, today));
  const found = dates.filter((d) => d !== null);
  if (found.length > 1 || found.includes("invalid")) return { error: "bad-date" };
  const words = allWords.filter((_, i) => dates[i] === null);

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

  const plain = rest.map(plainWord);
  const isIncome = sign === "+" || (!sign && plain.some((w) => INCOME_WORDS.has(w)));
  const type: TxType = isIncome ? "income" : "expense";
  const category = matchCategory(type, plain);

  return {
    type,
    amount,
    currency: unit ? (/^(\$|usd|dollar)/i.test(unit) ? "USD" : "KHR") : isDollars(amount) ? "USD" : null,
    category,
    // "5 coffee" needs no note repeating its category.
    note: note && note.toLowerCase() !== category ? note : null,
    occurred_on: found[0] ?? today,
  };
}

/** Whether an amount typed without a currency can only be dollars: riel has no cents. */
const isDollars = (amount: number) => amount < MIN_RIEL || !Number.isInteger(amount);

/** Lower case, without punctuation or digits around it. */
const plainWord = (word: string) =>
  word.toLowerCase().replace(/^[^\p{L}]+|[^\p{L}\p{M}]+$/gu, "");

/** The date a word names, null if it isn't a date, or "invalid" if it can't be used. */
function parseDay(word: string, today: string): string | "invalid" | null {
  const plain = plainWord(word);
  if (plain === "today") return today;
  if (YESTERDAY_WORDS.includes(plain)) return shiftDay(today, -1);

  const iso = ISO_DATE_RE.exec(word);
  const match = DATE_RE.exec(word);
  if (!iso && !match) return null;
  const [year, month, day] = iso ? iso.slice(1) : [match![3], match![2], match![1]];

  if (year) {
    const date = toDate(year.length === 2 ? `20${year}` : year, month, day);
    return date && date <= today ? date : "invalid";
  }
  // The latest such date up to today: in January, 28/12 means last year.
  const thisYear = Number(today.slice(0, 4));
  const date = [thisYear, thisYear - 1]
    .map((y) => toDate(String(y), month, day))
    .find((d) => d !== null && d <= today);
  return date && date >= shiftDay(today, -MAX_DAYS_WITHOUT_YEAR) ? date : "invalid";
}

/** YYYY-MM-DD, or null for a day that doesn't exist, such as 31/02. */
function toDate(year: string, month: string, day: string): string | null {
  const iso = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  const parsed = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(iso) ? iso : null;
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
