/** One key on the dial pad: what it types, and the letters printed under it. */
export type DialKeyDef = {
  digit: string;
  /** Printed under the digit. Empty for keys that carry none. */
  letters: string;
  /** What a screen reader says for the key, e.g. "2, A B C". */
  spoken: string;
};

export const DIAL_KEYS: readonly DialKeyDef[] = [
  { digit: "1", letters: "", spoken: "1" },
  { digit: "2", letters: "ABC", spoken: "2, A B C" },
  { digit: "3", letters: "DEF", spoken: "3, D E F" },
  { digit: "4", letters: "GHI", spoken: "4, G H I" },
  { digit: "5", letters: "JKL", spoken: "5, J K L" },
  { digit: "6", letters: "MNO", spoken: "6, M N O" },
  { digit: "7", letters: "PQRS", spoken: "7, P Q R S" },
  { digit: "8", letters: "TUV", spoken: "8, T U V" },
  { digit: "9", letters: "WXYZ", spoken: "9, W X Y Z" },
  { digit: "*", letters: "", spoken: "star" },
  // Holding 0 types the plus its label shows.
  { digit: "0", letters: "+", spoken: "0, plus" },
  { digit: "#", letters: "", spoken: "pound" },
];
