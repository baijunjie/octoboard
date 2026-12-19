/** The character a hidden secret's text is drawn with, one for each of its characters but its line breaks. */
const MASK_CHARACTER = "•";

/** `text` as a hidden secret field shows it: every character but a line break replaced by `MASK_CHARACTER`, so the
 * shown text has the secret's length and lines and nothing else of it. */
export function maskText(text: string): string {
  return text.replace(/[^\n]/g, MASK_CHARACTER);
}

/** The secret after an edit of its masked text: `secret` was shown as `maskText(secret)`, the edit left `edited` in the
 * field with the caret at `caret` (`null` where unknown). The edit replaced one stretch: what is before it is the
 * secret's own start, what follows the caret the secret's own end, and what was typed or pasted in between is taken as
 * it is. All masked characters look alike, so where they meet the caret says which were kept: a deletion among them
 * removes the ones at the caret. */
export function unmaskEdit(secret: string, edited: string, caret: number | null): string {
  const shown = maskText(secret);
  const end = caret ?? edited.length - commonSuffix(shown, edited);
  const kept = Math.min(edited.length - end, secret.length);
  let start = 0;
  const startLimit = Math.min(end, secret.length - kept);
  while (start < startLimit && shown[start] === edited[start]) start += 1;
  return secret.slice(0, start) + edited.slice(start, edited.length - kept) + secret.slice(secret.length - kept);
}

function commonSuffix(a: string, b: string): number {
  let length = 0;
  while (length < a.length && length < b.length && a[a.length - 1 - length] === b[b.length - 1 - length]) length += 1;
  return length;
}
