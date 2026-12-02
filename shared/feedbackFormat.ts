/**
 * Batch 59 (owner decision 2 Dec 2026) — constructive client feedback: Overview, then Areas of strength, then
 * Areas of improvement. It is stored as one text with these three headings, so older single-paragraph notes keep
 * working (they read as an Overview) and no database change is needed.
 */
export const FEEDBACK_SECTIONS = [
  { key: "overview", heading: "Overview" },
  { key: "strengths", heading: "Areas of strength" },
  { key: "improvements", heading: "Areas of improvement" },
] as const;
export type FeedbackParts = { overview: string; strengths: string; improvements: string };

export function composeFeedback(parts: FeedbackParts): string {
  return FEEDBACK_SECTIONS
    .map(s => ({ heading: s.heading, text: (parts[s.key] ?? "").trim() }))
    .filter(s => s.text)
    .map(s => `${s.heading}:\n${s.text}`)
    .join("\n\n");
}

const HEADING_LINE = /^\s*(overview|areas? of strengths?|strengths?|areas? (?:of|for) improvements?|improvements?)\s*:?\s*$/i;
const keyOf = (heading: string): keyof FeedbackParts => (/improve/i.test(heading) ? "improvements" : /strength/i.test(heading) ? "strengths" : "overview");

/** Reads a stored note back into its three parts. A note with no headings is all Overview. */
export function parseFeedback(text: string | null | undefined): FeedbackParts & { structured: boolean } {
  const out: FeedbackParts = { overview: "", strengths: "", improvements: "" };
  let current: keyof FeedbackParts = "overview";
  let structured = false;
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const m = HEADING_LINE.exec(line);
    if (m) { current = keyOf(m[1]!); structured = true; continue; }
    out[current] += (out[current] ? "\n" : "") + line;
  }
  return { overview: out.overview.trim(), strengths: out.strengths.trim(), improvements: out.improvements.trim(), structured };
}

/** What is missing for a constructive note, or null when all three parts are there. */
export function feedbackFormatProblem(parts: FeedbackParts): string | null {
  const missing = FEEDBACK_SECTIONS.filter(s => !(parts[s.key] ?? "").trim()).map(s => s.heading);
  return missing.length ? `Fill in: ${missing.join(", ")}.` : null;
}
