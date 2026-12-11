import {
  applyPolicy,
  createGuard,
  detectHeuristics,
  detectNer,
  loadNerClassifier,
  mergeSpans,
  premask,
  projectMaskedSpan,
  resolveKeepLabels,
  shouldRedact,
  type Span,
  type TokenClassifier,
} from "@nationaldesignstudio/rampart";

const KEEP_LABELS = resolveKeepLabels();

// Known-interesting cases from investigating several Rampart bugs. "flagged"
// ones are confirmed (via this exact pipeline, checking the *actual*
// protect() output, not just the pre-merge NER span - the two don't
// always agree, see "SSN sentinel, 2 names" vs "DOB-label date, 2 names"
// below) to either delete real content, let PII through via a mis-keep,
// or over-tag non-PII text into a redacted span (e.g. "I'm" folded into
// a GIVEN_NAME span - see "natural date phrasing" below, confirmed at the
// raw NER layer, before any of Rampart's own merge logic runs).
// Everything else is a comparison baseline.
const PRESETS: { label: string; text: string; flagged?: boolean }[] = [
  { label: "clean baseline", text: "My daughter is Becka Doe, and my son is Bobby Doe." },
  {
    label: "DOB-label date, 2 names (content loss)",
    text: "Hi, I'm Bob Doe. DOB 04/12/1981.  My daughter is Becka Doe, and my son is Bobby Doe",
    flagged: true,
  },
  {
    label: "REF-label date, 2 names (content loss)",
    text: "Hi, I'm Bob Doe. REF 04/12/1981.  My daughter is Becka Doe, and my son is Bobby Doe",
    flagged: true,
  },
  {
    label: "natural date phrasing, 2 names (NER merges \"I'm\" into the name)",
    text: "Hi, I'm Bob Doe. My birthday is 04/12/1981.  My daughter is Becka Doe, and my son is Bobby Doe",
    flagged: true,
  },
  {
    label: "SSN sentinel, 2 names (partial loss)",
    text: "Hi, I'm Bob Doe. SSN 123-45-6789.  My daughter is Becka Doe, and my son is Bobby Doe",
    flagged: true,
  },
  {
    label: "SSN sentinel, short, 2 names (no loss, just a miss)",
    text: "Hi, I'm Bob Doe. SSN 123-45-6789. My daughter is Becka Doe.",
  },
  { label: "PIN as ZIP_CODE (kept, not redacted)", text: "My PIN is 88213.", flagged: true },
  {
    label: "confirmation code as ZIP_CODE (kept)",
    text: "The confirmation code is 88213.",
    flagged: true,
  },
  { label: "same template, 12345 (no bug - inconsistent)", text: "My PIN is 12345." },
  { label: "phone extension (does NOT trigger ZIP)", text: "Please call me at (555) 555-1234 ext. 12345" },
  {
    label: "isolated Employee ID (offset corruption)",
    text: "Employee ID E-88213 if you need it.",
    flagged: true,
  },
  {
    label: "family description (3 bugs at once - realistic, not adversarial)",
    text: "My name is Bob Random, I was born in 1980-04-01.  My wife decided to keep her maiden name of 'Random', so she goes by Hellen Random-Random.  Our son is Bob Random II and our daughter (Helen) takes after her mom, and is Helen Random-Random",
    flagged: true,
  },
];

const inputEl = document.getElementById("input") as HTMLTextAreaElement;
const resetBtn = document.getElementById("resetSession") as HTMLButtonElement;
const showRawTokensEl = document.getElementById("showRawTokens") as HTMLInputElement;
const rawTokensBlock = document.getElementById("rawTokensBlock") as HTMLDivElement;

const heuristicSpansEl = document.getElementById("heuristicSpans") as HTMLDivElement;
const nerSpansEl = document.getElementById("nerSpans") as HTMLDivElement;
const mergedSpansEl = document.getElementById("mergedSpans") as HTMLDivElement;
const rawTokensEl = document.getElementById("rawTokens") as HTMLDivElement;
const protectOutputEl = document.getElementById("protectOutput") as HTMLDivElement;
const placeholderListEl = document.getElementById("placeholderList") as HTMLDivElement;

let classifier: TokenClassifier | null = null;
let guard: Awaited<ReturnType<typeof createGuard>> | null = null;

const presetsGoodEl = document.getElementById("presetsGood") as HTMLDivElement;
const presetsBadEl = document.getElementById("presetsBad") as HTMLDivElement;

function renderPresetGroup(el: HTMLDivElement, indices: number[]) {
  el.innerHTML = indices
    .map(
      (i) =>
        `<button class="preset-btn${PRESETS[i].flagged ? " flagged" : ""}" data-i="${i}">${PRESETS[i].label}</button>`,
    )
    .join("");
  el.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest("button[data-i]") as HTMLButtonElement | null;
    if (!btn) return;
    const preset = PRESETS[Number(btn.dataset.i)];
    inputEl.value = preset.text;
    runAll();
  });
}

renderPresetGroup(
  presetsGoodEl,
  PRESETS.map((_, i) => i).filter((i) => !PRESETS[i].flagged),
);
renderPresetGroup(
  presetsBadEl,
  PRESETS.map((_, i) => i).filter((i) => PRESETS[i].flagged),
);

async function init() {
  const [clf, g] = await Promise.all([loadNerClassifier({ device: "wasm" }), createGuard({ device: "wasm" })]);
  classifier = clf;
  guard = g;
  inputEl.value = PRESETS[1].text;
  await runAll();
}

function newGuard() {
  guard = null;
  resetBtn.disabled = true;
  resetBtn.textContent = "Resetting…";
  createGuard({ device: "wasm" }).then((g) => {
    guard = g;
    resetBtn.disabled = false;
    resetBtn.textContent = "Reset session ✓ (counters restarted)";
    runAll();
    window.setTimeout(() => {
      resetBtn.textContent = "Reset session";
    }, 1500);
  });
}

resetBtn.addEventListener("click", () => {
  newGuard();
});

showRawTokensEl.addEventListener("change", () => {
  rawTokensBlock.hidden = !showRawTokensEl.checked;
});

let debounceId: number | undefined;
inputEl.addEventListener("input", () => {
  window.clearTimeout(debounceId);
  debounceId = window.setTimeout(runAll, 300);
});

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function renderSpanList(el: HTMLElement, spans: Span[], text: string, annotateKeep: boolean) {
  if (spans.length === 0) {
    el.innerHTML = `<div class="empty">(none)</div>`;
    return;
  }
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  el.innerHTML = sorted
    .map((s) => {
      const keep = annotateKeep ? !shouldRedact(s.label, KEEP_LABELS) : null;
      const cls = annotateKeep ? (keep ? "keep" : "redact") : "";
      const verdict = annotateKeep ? `<span class="verdict">${keep ? "KEEP" : "REDACT"}</span>` : "";
      return `<div class="span-row ${cls}">
        <span class="label">${s.label}</span>
        <span class="text">${escapeHtml(text.slice(s.start, s.end))}</span>
        <span class="source">${s.source}</span>
        ${verdict}
        <span class="score">${s.score.toFixed(3)}</span>
      </div>`;
    })
    .join("");
}

async function runAll() {
  if (!classifier || !guard) return;
  const text = inputEl.value;
  if (!text) {
    heuristicSpansEl.innerHTML = nerSpansEl.innerHTML = mergedSpansEl.innerHTML = rawTokensEl.innerHTML = "";
    protectOutputEl.textContent = "";
    placeholderListEl.innerHTML = "";
    return;
  }

  // --- diagnostic pipeline: mirrors what protect() does internally, but
  // never touches the guard's session table. Safe to run on every keystroke.
  const heuristics = detectHeuristics(text);
  const pm = premask(text, heuristics);

  const nerMasked = await detectNer(pm.masked, classifier);
  const nerRaw = nerMasked.map((s) => projectMaskedSpan(s, text, pm)).filter((s): s is Span => s !== null);

  const merged = mergeSpans([...heuristics, ...nerRaw]);

  renderSpanList(heuristicSpansEl, heuristics, text, false);
  renderSpanList(nerSpansEl, nerRaw, text, false);
  renderSpanList(mergedSpansEl, merged, text, true);

  if (showRawTokensEl.checked) {
    const raw = (await classifier(pm.masked, { aggregation_strategy: "none" } as any)) as unknown as Array<{
      entity?: string;
      score: number;
      word: string;
      index?: number;
    }>;
    rawTokensEl.innerHTML = raw
      .map(
        (t) =>
          `<span class="token-chip"><span class="tag">${t.entity ?? "?"}</span> "${escapeHtml(t.word)}" ${t.score.toFixed(2)} @${t.index ?? "?"}</span>`,
      )
      .join("");
  }

  // --- the one real, mutating call: this is protect() as a consumer would
  // actually use it. Every call here DOES mint real placeholder numbers in
  // the guard's session table - that's intentional for this lab (you're
  // here to see exactly that behavior), unlike the main demo, which calls
  // this only once per submission. Use "Reset session" for a clean slate.
  const result = await guard.protect(text);
  const highlighted = escapeHtml(result.text).replace(
    /\[[A-Z_]+_\d+\]/g,
    (m) => `<mark class="ph">${m}</mark>`,
  );
  protectOutputEl.innerHTML = highlighted;

  if (result.placeholders.length === 0) {
    placeholderListEl.innerHTML = `<div class="empty">(none)</div>`;
  } else {
    placeholderListEl.innerHTML = result.placeholders
      .map((p) => `<div class="span-row"><span class="label">${escapeHtml(p)}</span></div>`)
      .join("");
  }
}

init();
