/**
 * Guesses a product's category (and a photo search term) from its name, for shops that leave the
 * category empty or "General". Rules are checked in order; the first keyword found wins.
 */
type Rule = { category: string; words: string[]; photo: string };

const RULES: Rule[] = [
  // Mobile & electronics
  { category: "Mobile Accessories", words: ["data cable", "cable", "charger", "adapter", "earphone", "earbud", "headphone", "neckband", "power bank", "powerbank", "tempered", "screen guard", "back cover", "mobile cover", "battery", "otg", "memory card", "pendrive"], photo: "phone charger cable" },
  // Clothing & footwear
  { category: "Footwear", words: ["shoe", "sneaker", "sandal", "slipper", "chappal", "boot", "loafer", "crocs", "floater"], photo: "shoes" },
  { category: "T-Shirts", words: ["t-shirt", "t shirt", "tshirt", "tee", "polo"], photo: "t-shirt" },
  { category: "Shirts", words: ["shirt", "kurta"], photo: "shirt clothing" },
  { category: "Jeans & Pants", words: ["jeans", "jins", "denim", "pant", "trouser", "cargo", "chino", "lower", "track pant", "jogger", "legging"], photo: "jeans" },
  { category: "Shorts", words: ["short", "bermuda", "capri"], photo: "shorts clothing" },
  { category: "Innerwear", words: ["underwear", "brief", "vest", "bra", "panty", "boxer", "baniyan", "socks", "soces"], photo: "socks" },
  { category: "Accessories", words: ["belt", "wallet", "cap", "watch", "sunglass", "perfume", "deo", "bag"], photo: "leather belt" },
  // Grocery
  { category: "Dairy", words: ["milk", "curd", "dahi", "paneer", "butter", "ghee", "cheese", "lassi", "buttermilk", "chaach"], photo: "milk dairy" },
  { category: "Beverages", words: ["tea", "chai", "coffee", "juice", "cola", "pepsi", "coke", "sprite", "drink", "water bottle", "soda", "mojito", "shake"], photo: "beverage drink" },
  { category: "Snacks", words: ["biscuit", "cookie", "chips", "namkeen", "bhujia", "kurkure", "chocolate", "wafer", "cake", "rusk", "mixture"], photo: "snacks" },
  { category: "Personal Care", words: ["soap", "shampoo", "toothpaste", "brush", "cream", "lotion", "face wash", "hair oil", "sanitizer", "razor"], photo: "soap toiletries" },
  { category: "Staples", words: ["atta", "flour", "rice", "chawal", "dal", "sugar", "salt", "maida", "besan", "suji", "rava", "poha", "oil", "masala", "spice", "haldi", "mirch", "jeera"], photo: "rice grains" },
  { category: "Fruits & Vegetables", words: ["onion", "potato", "tomato", "apple", "banana", "mango", "vegetable", "fruit", "aloo", "pyaz"], photo: "fresh vegetables" },
  { category: "Household", words: ["detergent", "surf", "vim", "harpic", "phenyl", "broom", "mop", "bucket", "tissue", "agarbatti", "matchbox"], photo: "household cleaning" },
  { category: "Stationery", words: ["pen", "pencil", "notebook", "copy", "folder", "file", "eraser", "marker", "stapler", "register"], photo: "stationery" },
  // Food menu (restaurants)
  { category: "Fast Food", words: ["pizza", "burger", "sandwich", "fries", "momos", "roll", "noodle", "pasta", "chowmein"], photo: "fast food" },
  { category: "Meals", words: ["thali", "biryani", "paratha", "naan", "roti", "paneer tikka", "dal makhani"], photo: "indian thali" },
];

// Shop spellings and short words that search badly on their own.
const PHOTO_WORD: Record<string, string> = {
  jins: "jeans", soces: "socks", short: "shorts", shoe: "shoes", pant: "trousers", tee: "t-shirt",
  cable: "usb cable", "data cable": "usb cable", battery: "phone battery", lower: "track pants",
  copy: "notebook", file: "file folder", cap: "baseball cap", roll: "kathi roll", tea: "tea cup",
};

const UNSET = new Set(["", "general", "uncategorized", "uncategorised", "other", "others", "misc"]);

/** True when a category is empty or a placeholder like "General". */
export function isUnsetCategory(category: string | null | undefined): boolean {
  return UNSET.has(String(category ?? "").trim().toLowerCase());
}

function findRule(name: string): { rule: Rule; word: string } | null {
  const text = ` ${String(name || "").toLowerCase().replace(/[^a-z0-9 -]+/g, " ").replace(/\s+/g, " ")} `;
  for (const rule of RULES) {
    // Whole-word start match: "pen" must not hit "pendrive" or "open"; plurals ("shoes") still match.
    const word = rule.words.find((w) => new RegExp(`[ -]${w.replace(/[-\s]/g, "[ -]?")}(s|es)?[ -]`).test(text));
    if (word) return { rule, word };
  }
  return null;
}

export function guessCategory(name: string): string | null {
  return findRule(name)?.rule.category ?? null;
}

/**
 * Photo search terms, best first: the keyword found in the name ("belt"), then the category's
 * general term, else the name without sizes and filler words.
 */
export function photoSearchTerms(name: string): string[] {
  const hit = findRule(name);
  if (hit) return [PHOTO_WORD[hit.word] ?? hit.word, hit.rule.photo];
  const cleaned = String(name || "")
    .replace(/\d+(\.\d+)?\s*(kg|g|gm|ml|l|ltr|pcs|pc|xl|xxl|wt|w)?\b/gi, " ")
    .replace(/\b(premium|ultra|new|big|size|best|combo|copy|item|product|mobile|web)\b/gi, " ")
    .replace(/[^a-zA-Z ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length >= 3 ? [cleaned] : [];
}
