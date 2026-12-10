import { useEffect, useMemo, useState } from "react";
import {
  openLogStream,
  setAttachmentPolicy,
  setMiddleware,
  submit,
  type Submission,
} from "./api";
import { BACKEND_URL, RAMPART_LAB_URL } from "./config";
import { detectSpans, protectText, revealSpans, type RevealedSpan } from "./rampart";
import type { Span } from "@nationaldesignstudio/rampart";

const SAMPLE_MESSAGE =
  "Hi, I'm Jane Doe — DOB 04/12/1981, SSN 123-45-6789. Employee ID E-88213 if you need it.";
const SAMPLE_ATTACHMENT_URL = "/samples/id_scan.png";

type AttachmentPolicy = "warn" | "block";
type MiddlewareState = "on" | "off";

// Matches both Rampart's `[GIVEN_NAME_1]`-style placeholders and Presidio's
// `<ENTITY_TYPE>`-style tokens, since the middleware and backend panels can
// show either depending on which layers were on for a given submission.
const PLACEHOLDER_RE = /\[[A-Z_]+_\d+\]|<[A-Z_]+>/g;

// Builds the "payload leaving the browser" preview from detectSpans()
// alone - never from guard.protect(). protect() doesn't just detect, it
// *writes* a new counter into Rampart's session table for every distinct
// substring it's given, so calling it on every keystroke (as the user
// types a name letter by letter) mints a pile of real, numbered
// placeholders for text that was never actually sent anywhere. Here we
// only ever show the label, not a real `[GIVEN_NAME_7]`-style token - the
// real, numbered placeholder is only minted once, in handleSubmit, for
// the text that actually goes out. Only rendered while Rampart is enabled
// (see the preview block below), so every span shown here is redacted.
function highlightPreview(text: string, spans: Span[]) {
  if (spans.length === 0) return [text];
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  const parts: (string | JSX.Element)[] = [];
  let cursor = 0;
  sorted.forEach((s, i) => {
    if (s.start > cursor) parts.push(text.slice(cursor, s.start));
    parts.push(
      <mark className="pii-redacted" key={`prev-${i}`}>
        [{s.label}]
      </mark>,
    );
    cursor = s.end;
  });
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts;
}

function highlightPlaceholders(text: string) {
  const parts: (string | JSX.Element)[] = [];
  let lastIndex = 0;
  let i = 0;
  for (const match of text.matchAll(PLACEHOLDER_RE)) {
    const start = match.index ?? 0;
    if (start > lastIndex) parts.push(text.slice(lastIndex, start));
    parts.push(
      <mark className="pii-redacted" key={`ph-${i++}`}>
        {match[0]}
      </mark>,
    );
    lastIndex = start + match[0].length;
  }
  if (lastIndex < text.length) parts.push(text.slice(lastIndex));
  return parts;
}

function highlightRevealed(text: string, spans: RevealedSpan[]) {
  if (spans.length === 0) return [text];
  const parts: (string | JSX.Element)[] = [];
  let cursor = 0;
  spans.forEach((s, i) => {
    if (s.start > cursor) parts.push(text.slice(cursor, s.start));
    parts.push(
      <mark className="pii-revealed" key={`rv-${i}`}>
        {s.revealed}
      </mark>,
    );
    cursor = s.end;
  });
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts;
}

// Same substitution as highlightRevealed, but as a plain string - for the
// console trace below, which can't render JSX.
function revealedPlainText(text: string, spans: RevealedSpan[]) {
  if (spans.length === 0) return text;
  let out = "";
  let cursor = 0;
  for (const s of spans) {
    out += text.slice(cursor, s.start) + s.revealed;
    cursor = s.end;
  }
  return out + text.slice(cursor);
}

// Numbers each submission's console trace so its stages (frontend → gateway
// → backend → gateway → frontend) are easy to follow as one group, even
// with several submissions in the console's history.
let traceCounter = 0;

export default function App() {
  const [rampartEnabled, setRampartEnabled] = useState(false);

  const [message, setMessage] = useState(SAMPLE_MESSAGE);
  const [attachment, setAttachment] = useState<File | null>(null);
  const [rawSpans, setRawSpans] = useState<Span[]>([]);

  const [policy, setPolicy] = useState<AttachmentPolicy>("warn");
  const [middleware, setMiddlewareState] = useState<MiddlewareState>("off");
  const [submitting, setSubmitting] = useState(false);
  const [lastResult, setLastResult] = useState<{ ok: boolean; status: number; body: any } | null>(null);
  const [lastOutgoing, setLastOutgoing] = useState<string | null>(null);
  const [replyRaw, setReplyRaw] = useState<string | null>(null);
  const [replySpans, setReplySpans] = useState<RevealedSpan[]>([]);

  // Set directly from each /submit response - never polled. Keeps the
  // network tab showing exactly one request per demo action instead of a
  // recurring background fetch.
  const [lastSubmission, setLastSubmission] = useState<Submission | null>(null);

  // Warm up the Rampart classifier in the background as soon as the page
  // loads, so the first "protect" call in the demo isn't the slow one.
  useEffect(() => {
    protectText("warmup");
  }, []);

  // Recompute the "payload leaving the browser" preview whenever the
  // message changes. detectSpans() only detects (local heuristics + NER);
  // it never touches Rampart's session table, so typing freely here never
  // mints real placeholder numbers - see highlightPreview above.
  useEffect(() => {
    let cancelled = false;
    detectSpans(message).then((spans) => {
      if (!cancelled) setRawSpans(spans);
    });
    return () => {
      cancelled = true;
    };
  }, [message]);

  // privacy-gateway's log tail used to render as its own scrolling list in
  // the Middleware panel; that's gone (see the panel below), but the stream
  // is still worth having - it just belongs in the browser console with
  // everything else, not as a second log UI next to the devtools one.
  useEffect(() => {
    const source = openLogStream((line) => {
      console.log("%c[privacy-gateway]", "color:#7fb4ff", line);
    });
    return () => source.close();
  }, []);

  const highlightedPreview = useMemo(() => {
    return highlightPreview(message, rawSpans);
  }, [message, rawSpans]);

  async function toggleRampart() {
    setRampartEnabled((prev) => !prev);
  }

  async function handleReset() {
    setRampartEnabled(false);
    setMessage("");
    setAttachment(null);
    setRawSpans([]);
    setSubmitting(false);
    setLastResult(null);
    setLastOutgoing(null);
    setReplyRaw(null);
    setReplySpans([]);
    setLastSubmission(null);
    setPolicy("warn");
    setMiddlewareState("off");
    await Promise.all([setAttachmentPolicy("warn"), setMiddleware("off")]);
  }

  async function toggleMiddleware() {
    const next: MiddlewareState = middleware === "on" ? "off" : "on";
    setMiddlewareState(next);
    await setMiddleware(next);
  }

  async function handlePolicyChange(next: AttachmentPolicy) {
    setPolicy(next);
    await setAttachmentPolicy(next);
  }

  async function useSampleAttachment() {
    const resp = await fetch(SAMPLE_ATTACHMENT_URL);
    const blob = await resp.blob();
    setAttachment(new File([blob], "id_scan.png", { type: "image/png" }));
  }

  async function handleSubmit() {
    setSubmitting(true);
    setReplyRaw(null);
    setReplySpans([]);
    const n = ++traceCounter;
    console.groupCollapsed(`%c[trace #${n}] submit`, "color:#9aa0a6;font-weight:bold");
    try {
      // The one real, mutating protect() call: this is what actually mints
      // this submission's placeholder numbers in Rampart's session table
      // (and what reveal() below will look them up against). Everything
      // before this point (the live preview) only ever used the
      // non-mutating detectSpans().
      const outgoing = rampartEnabled ? (await protectText(message)).text : message;
      setLastOutgoing(outgoing);
      console.log("%c① frontend → gateway (POST /submit)", "color:#7fb4ff", {
        message: outgoing,
        attachment: attachment?.name ?? null,
      });

      const result = await submit(outgoing, attachment);
      setLastResult(result);

      if (!result.ok) {
        console.log("%c✗ gateway blocked the request", "color:#ff9a9a", result.body);
        return;
      }

      // Backend panel renders straight off this response - see api.ts and
      // backend-api/app/main.py's /submit, which now returns the full
      // stored record instead of just {id, status}.
      const submission = result.body as Submission;
      setLastSubmission(submission);
      console.log("%c② gateway → backend", "color:#7fb4ff", {
        message: submission.message,
        pii_warning: submission.pii_warning,
      });

      // The other half of Rampart's job: the backend only ever saw
      // placeholders, so its reply only ever echoes placeholders back. This
      // guard's session table (the one that ran protect() above) is what
      // turns them back into real values for display here - that lookup
      // never leaves the browser either.
      const reply: string | undefined = submission.reply;
      if (reply) {
        setReplyRaw(reply);
        console.log("%c③ backend → gateway → frontend (reply, over the wire)", "color:#7fb4ff", reply);
        const spans = await revealSpans(reply);
        setReplySpans(spans);
        console.log(
          "%c④ frontend reveal() — shown to you, never left the browser",
          "color:#8fe3a8",
          revealedPlainText(reply, spans),
        );
      }
    } finally {
      console.groupEnd();
      setSubmitting(false);
    }
  }

  // `badge` is the compact header pill; `detail` is its hover tooltip, since
  // the old full-width verdict banner no longer has room to spell this out.
  let verdict: { color: string; badge: string; detail: string } = {
    color: "grey",
    badge: "No data",
    detail: "Nothing received yet",
  };
  if (lastResult && !lastResult.ok) {
    verdict = {
      color: "amber-block",
      badge: "Blocked",
      detail: `Blocked (${lastResult.status}) — nothing reached the backend`,
    };
  } else if (lastSubmission) {
    if (lastSubmission.pii_warning) {
      verdict = { color: "amber", badge: "Flagged", detail: `Flagged: ${lastSubmission.pii_warning}` };
    } else if (/\d{3}-\d{2}-\d{4}|E-\d{5}/.test(lastSubmission.message)) {
      verdict = { color: "red", badge: "PII Found", detail: "PII reached the backend" };
    } else {
      verdict = { color: "green", badge: "Clean", detail: "Clean" };
    }
  }

  return (
    <div className="page">
      <header className="header">
        <div className="title-row">
          <h1>PII Defense-in-Depth</h1>
          <button className="lab-link-btn" onClick={handleReset} type="button">
            Reset
          </button>
          <a href={RAMPART_LAB_URL} target="_blank" rel="noreferrer" className="lab-link-btn">
            Open Rampart Lab ↗
          </a>
        </div>
        <p className="subtitle">Browser (Rampart) → Middleware (Presidio) → Backend.</p>
      </header>

      <main className="panels">
        <section className="panel">
          <div className="panel-header">
            <h2>Frontend</h2>
            <button
              className={rampartEnabled ? "state-pill on" : "state-pill off"}
              onClick={toggleRampart}
              title="Click to toggle Rampart"
            >
              Rampart {rampartEnabled ? "ON" : "OFF"}
            </button>
          </div>

          <label>
            Message
            <textarea rows={4} value={message} onChange={(e) => setMessage(e.target.value)} />
          </label>
          <label>
            Attachment
            <input
              type="file"
              accept="image/png,image/jpeg"
              onChange={(e) => setAttachment(e.target.files?.[0] ?? null)}
            />
          </label>
          <div className="attachment-row">
            {attachment && <span className="attachment-name">📎 {attachment.name}</span>}
            <button className="link-btn" onClick={useSampleAttachment} type="button">
              Use sample ID card
            </button>
            {attachment && (
              <button className="link-btn" onClick={() => setAttachment(null)} type="button">
                Clear
              </button>
            )}
          </div>

          {rampartEnabled && (
            <div className="preview">
              <div className="preview-label">Payload leaving the browser (preview)</div>
              <div className="preview-text">{highlightedPreview}</div>
              <div className="legend">
                <span className="pii-redacted legend-swatch" /> Rampart would redact this
              </div>
            </div>
          )}

          <button className="submit-btn" onClick={handleSubmit} disabled={submitting}>
            {submitting ? "Submitting…" : "Submit"}
          </button>

          {lastResult && (
            <div className={lastResult.ok ? "banner banner-ok" : "banner banner-error"}>
              {lastResult.ok
                ? `Submitted — id #${lastResult.body.id}`
                : `${lastResult.status}: ${lastResult.body.error ?? "rejected"}${
                    lastResult.body.entities ? ` (${lastResult.body.entities.join(", ")})` : ""
                  }`}
            </div>
          )}

          {replyRaw && (
            <div className="preview reply-block">
              <div className="preview-label">Reply from backend — after Rampart's reveal()</div>
              <div className="preview-text">{highlightRevealed(replyRaw, replySpans)}</div>
              <div className="legend">
                <span className="pii-revealed legend-swatch" /> revealed locally — the real value never
                crossed the network
              </div>
            </div>
          )}
        </section>

        <section className="panel">
          <div className="panel-header">
            <h2>Middleware</h2>
            <button
              className={middleware === "on" ? "state-pill on" : "state-pill off"}
              onClick={toggleMiddleware}
              title="Click to route through Presidio, or straight to the backend"
            >
              Presidio {middleware === "on" ? "ON" : "OFF"}
            </button>
          </div>
          <div className="toggle-row-static">
            Attachment policy:
            <button
              className={policy === "warn" ? "pill active" : "pill"}
              onClick={() => handlePolicyChange("warn")}
            >
              warn
            </button>
            <button
              className={policy === "block" ? "pill active" : "pill"}
              onClick={() => handlePolicyChange("block")}
            >
              block
            </button>
          </div>
          <div className="preview">
            <div className="preview-label">Received from Frontend</div>
            <div className="preview-text">
              {lastOutgoing ? highlightPlaceholders(lastOutgoing) : <span className="empty-inbox">Nothing received yet.</span>}
            </div>
          </div>

          <div className="preview">
            <div className="preview-label">Sent to Backend</div>
            <div className="preview-text">
              {lastResult && !lastResult.ok ? (
                <span className="empty-inbox">Blocked — nothing reached the backend.</span>
              ) : lastSubmission ? (
                highlightPlaceholders(lastSubmission.message)
              ) : (
                <span className="empty-inbox">Nothing sent yet.</span>
              )}
            </div>
          </div>
        </section>

        <section className="panel">
          <div className="panel-header">
            <h2>Backend</h2>
            <span className={`verdict-pill badge-${verdict.color}`} title={verdict.detail}>
              {verdict.badge}
            </span>
          </div>
          {lastSubmission ? (
            <div className="submission-card">
              <div>
                <strong>#{lastSubmission.id}</strong>
              </div>
              <div className="submission-message">{lastSubmission.message}</div>
              {lastSubmission.has_attachment && (
                <img
                  className="thumb"
                  src={`${BACKEND_URL}/attachments/${lastSubmission.id}`}
                  alt="attachment"
                />
              )}
              {lastSubmission.pii_warning && (
                <div className="warning-chip">⚠ {lastSubmission.pii_warning}</div>
              )}
            </div>
          ) : (
            <div className="empty-inbox">No submissions yet.</div>
          )}

          {replyRaw && (
            <div className="preview reply-block">
              <div className="preview-label">Reply sent back — over the wire</div>
              <div className="preview-text">{highlightPlaceholders(replyRaw)}</div>
              <div className="legend">
                <span className="pii-redacted legend-swatch" /> placeholder, as sent over the wire
              </div>
            </div>
          )}
        </section>
      </main>

      <footer className="footer">All data on this page is fake. Nothing here is a real person's information.</footer>
    </div>
  );
}
