import {
  applyPolicy,
  createGuard,
  detectHeuristics,
  detectNer,
  loadNerClassifier,
  mergeSpans,
  PLACEHOLDER_PATTERN,
  type ScrubResult,
  type Span,
  type TokenClassifier,
} from "@nationaldesignstudio/rampart";

export { PLACEHOLDER_PATTERN };

type ChatGuard = Awaited<ReturnType<typeof createGuard>>;

let guardPromise: Promise<ChatGuard> | null = null;
let classifierPromise: Promise<TokenClassifier> | null = null;

// Both the guard (for protect()) and the raw NER classifier (for span
// highlighting, see detectSpans below) load the same ONNX model, so we
// kick both off once in the background and reuse them for the page's
// lifetime rather than reloading per keystroke.
export function getGuard(): Promise<ChatGuard> {
  if (!guardPromise) guardPromise = createGuard();
  return guardPromise;
}

function getClassifier(): Promise<TokenClassifier> {
  if (!classifierPromise) classifierPromise = loadNerClassifier();
  return classifierPromise;
}

/** Runs user-visible text to the outgoing placeholder form, exactly what
 * ships when the Rampart toggle is ON. */
export async function protectText(text: string): Promise<ScrubResult> {
  const guard = await getGuard();
  return guard.protect(text);
}

/** The spans Rampart *would* redact, independent of whether the toggle is
 * on - used to highlight raw PII in red when it is OFF (i.e. what is
 * actually about to leave the browser unprotected). Mirrors protect()'s
 * own detect→merge→policy pipeline without touching the session table. */
export async function detectSpans(text: string): Promise<Span[]> {
  const heuristicSpans = detectHeuristics(text);
  const classifier = await getClassifier();
  const nerSpans = await detectNer(text, classifier);
  const merged = mergeSpans([...heuristicSpans, ...nerSpans]);
  return applyPolicy(merged);
}

/** The other half of the round trip: given text that came back from the
 * server - which may contain this session's own `[LABEL_N]` placeholders -
 * restore the real values the guard remembers, using the *same* guard
 * instance that minted them (reveal() is a lookup against its session
 * table, so this only works for the browser tab/guard that ran protect()).
 * Any token the table doesn't recognize (including Presidio's `<ENTITY>`
 * tokens, which use angle brackets and were never in that table to begin
 * with) is left exactly as-is - reveal() never fabricates a value. */
export async function revealText(text: string): Promise<string> {
  const guard = await getGuard();
  return guard.reveal(text);
}

export interface RevealedSpan {
  start: number;
  end: number;
  placeholder: string;
  /** The real value, or the placeholder itself if this guard's session
   * table doesn't recognize it (e.g. it came from another tab/session, or
   * it's a Presidio `<ENTITY>` token rather than a Rampart placeholder). */
  revealed: string;
}

/** Per-placeholder reveal, for UI diffing: which spans in `text` are
 * Rampart placeholders, and what each one reveals to. */
export async function revealSpans(text: string): Promise<RevealedSpan[]> {
  const guard = await getGuard();
  const spans: RevealedSpan[] = [];
  for (const match of text.matchAll(PLACEHOLDER_PATTERN)) {
    const start = match.index ?? 0;
    spans.push({
      start,
      end: start + match[0].length,
      placeholder: match[0],
      revealed: guard.reveal(match[0]),
    });
  }
  return spans;
}
