/**
 * Batch 71 (found on the live site, 15 Dec 2026): when the server refuses an input (a date that does not exist, a
 * range that is too long), the refusal travelled as a block of technical text and that is what the screen showed.
 * This turns it into the plain sentences that were written for the person.
 */
export function inputProblemText(message: unknown): string | null {
  if (typeof message !== "string") return null;
  const text = message.trim();
  if (!text.startsWith("[") || !text.endsWith("]")) return null;
  let issues: unknown;
  try { issues = JSON.parse(text); } catch { return null; }
  if (!Array.isArray(issues) || issues.length === 0) return null;
  const lines: string[] = [];
  for (const issue of issues) {
    if (!issue || typeof issue !== "object" || typeof (issue as { message?: unknown }).message !== "string" || !("path" in issue)) return null;
    const line = String((issue as { message: string }).message).trim();
    if (line && !lines.includes(line)) lines.push(line);
  }
  if (lines.length === 0) return null;
  // Sentences written for people come first; the generic "Invalid input…" ones are kept only if nothing else exists.
  const written = lines.filter(l => !/^(Invalid|Required|Too (small|big)|Unrecognized|Expected)\b/i.test(l));
  const use = (written.length ? written : ["Something in what was entered is not valid. Check the fields and try again."]).slice(0, 3);
  return use.map(l => (/[.!?؟]$/.test(l) ? l : `${l}.`)).join(" ");
}
