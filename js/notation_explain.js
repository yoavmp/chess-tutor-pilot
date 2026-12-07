// Direct port of app/notation.py -- Hebrew explanations for chess
// notation tokens (squares, SAN move tokens, the compact legend).
// Pure text in, pure text out; static/js/notation.js (unmodified, copied
// verbatim) does the LTR-wrapping/popup UI around whatever text this
// module produces.

export const PIECE_NAMES_HE = { K: "המלך", Q: "המלכה", R: "הצריח", B: "הרץ", N: "הפרש" };
const FEMININE_PIECES = new Set(["Q"]);
export const COLOR_HE = { white: "הלבן", black: "השחור" };
export const PROMOTION_NAMES_HE = { q: "מלכה", r: "צריח", b: "רץ", n: "פרש" };

export const LEGEND = [
  ["K", "מלך"],
  ["Q", "מלכה"],
  ["R", "צריח"],
  ["B", "רץ"],
  ["N", "פרש"],
  ["(בלי אות)", "לרגלי (חייל) אין אות משלו בתיעוד -- מופיע רק שם המשבצת"],
  ["x", "לכידה של כלי יריב"],
  ["+", "שח"],
  ["#", "שח ומט"],
  ["=", "הכתרה: הרגלי הגיע לשורה האחרונה והפך לכלי אחר"],
  ["O-O", "הצרחה קצרה (צד המלך)"],
  ["O-O-O", "הצרחה ארוכה (צד המלכה)"],
];

export function explainSquare(square) {
  const fileLetter = square[0];
  const rankDigit = square[1];
  return `זו המשבצת בטור ${fileLetter} ובשורה ${rankDigit}.`;
}

function pieceVerb(piece, capture) {
  const feminine = FEMININE_PIECES.has(piece);
  if (capture) return feminine ? "לכדה" : "לכד";
  return feminine ? "עברה" : "עבר";
}

export function explainMove(move) {
  const piece = move.piece;
  const to = move.to;
  const frm = move.from;
  const capture = Boolean(move.capture);
  const promotion = move.promotion;
  let text;

  if (move.castle) {
    const side = move.castle === "kingside" ? "קצרה" : "ארוכה";
    text = `בוצעה הצרחה ${side}: המלך עבר למשבצת ${to}.`;
  } else if (piece === "P") {
    const colorWord = COLOR_HE[move.color];
    if (move.en_passant) {
      text = `הרגלי ${colorWord} לכד כלי דרך הילוכו (אן פסאן) במשבצת ${to}.`;
    } else if (promotion) {
      const promotedName = PROMOTION_NAMES_HE[promotion];
      text = capture
        ? `הרגלי ${colorWord} לכד כלי והוכתר ל${promotedName} במשבצת ${to}.`
        : `הרגלי ${colorWord} הגיע למשבצת ${to} והוכתר ל${promotedName}.`;
    } else if (capture) {
      text = `הרגלי ${colorWord} לכד כלי במשבצת ${to}.`;
    } else {
      text = `הרגלי ${colorWord} התקדם למשבצת ${to}.`;
    }
  } else {
    const name = PIECE_NAMES_HE[piece];
    const verb = pieceVerb(piece, capture);
    const sourceClause = move.disambiguation ? ` ממשבצת ${frm}` : "";
    text = capture ? `${name}${sourceClause} ${verb} כלי במשבצת ${to}.` : `${name}${sourceClause} ${verb} למשבצת ${to}.`;
  }

  if (move.checkmate) {
    text += " זהו שח ומט -- סוף המשחק.";
  } else if (move.check) {
    text += " זהו שח.";
  }

  return text;
}
