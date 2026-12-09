import { useEffect, useMemo, useRef, useState } from "react";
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

const PLACEHOLDER_RE = /\[[A-Z_]+_\d+\]/g;

// Builds the "payload leaving the browser" preview from detectSpans()
// alone - never from guard.protect(). protect() doesn't just detect, it
// *writes* a new counter into Rampart's session table for every distinct
// substring it's given, so calling it on every keystroke (as the user
// types a name letter by letter) mints a pile of real, numbered
// placeholders for text that was never actually sent anywhere. Here we
// only ever show the label, not a real `[GIVEN_NAME_7]`-style token - the
// real, numbered placeholder is only minted once, in handleSubmit, for
// the text that actually goes out.
function highlightPreview(text: string, spans: Span[], rampartEnabled: boolean) {
  if (spans.length === 0) return [text];
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  const parts: (string | JSX.Element)[] = [];
  let cursor = 0;
  sorted.forEach((s, i) => {
    if (s.start > cursor) parts.push(text.slice(cursor, s.start));
    parts.push(
      <mark className={rampartEnabled ? "pii-redacted" : "pii-raw"} key={`prev-${i}`}>
        {rampartEnabled ? `[${s.label}]` : text.slice(s.start, s.end)}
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

export default function App() {
  const [rampartEnabled, setRampartEnabled] = useState(false);

  const [message, setMessage] = useState(SAMPLE_MESSAGE);
  const [attachment, setAttachment] = useState<File | null>(null);
  const [rawSpans, setRawSpans] = useState<Span[]>([]);

  const [policy, setPolicy] = useState<AttachmentPolicy>("warn");
  const [middleware, setMiddlewareState] = useState<MiddlewareState>("off");
  const [submitting, setSubmitting] = useState(false);
  const [lastResult, setLastResult] = useState<{ ok: boolean; status: number; body: any } | null>(null);
  const [replyRaw, setReplyRaw] = useState<string | null>(null);
  const [replySpans, setReplySpans] = useState<RevealedSpan[]>([]);

  const [logLines, setLogLines] = useState<string[]>([]);
  // Set directly from each /submit response - never polled. Keeps the
  // network tab showing exactly one request per demo action instead of a
  // recurring background fetch.
  const [lastSubmission, setLastSubmission] = useState<Submission | null>(null);

  const logRef = useRef<HTMLDivElement>(null);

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

  useEffect(() => {
    const source = openLogStream((line) => {
      setLogLines((prev) => [...prev.slice(-199), line]);
    });
    return () => source.close();
  }, []);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [logLines]);

  const highlightedPreview = useMemo(() => {
    return highlightPreview(message, rawSpans, rampartEnabled);
  }, [message, rawSpans, rampartEnabled]);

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
    try {
      // The one real, mutating protect() call: this is what actually mints
      // this submission's placeholder numbers in Rampart's session table
      // (and what reveal() below will look them up against). Everything
      // before this point (the live preview) only ever used the
      // non-mutating detectSpans().
      const outgoing = rampartEnabled ? (await protectText(message)).text : message;
      const result = await submit(outgoing, attachment);
      setLastResult(result);
      // Backend panel renders straight off this response - see api.ts and
      // backend-api/app/main.py's /submit, which now returns the full
      // stored record instead of just {id, status}. A blocked (422)
      // submission never reached the backend, so leave the previous
      // submission on display rather than clearing it.
      if (result.ok) setLastSubmission(result.body as Submission);

      // The other half of Rampart's job: the backend only ever saw
      // placeholders, so its reply only ever echoes placeholders back. This
      // guard's session table (the one that ran protect() above) is what
      // turns them back into real values for display here - that lookup
      // never leaves the browser either.
      const reply: string | undefined = result.body?.reply;
      if (reply) {
        setReplyRaw(reply);
        revealSpans(reply).then(setReplySpans);
      }
    } finally {
      setSubmitting(false);
    }
  }

  let verdict: { color: string; label: string } = { color: "grey", label: "Nothing received yet" };
  if (lastResult && !lastResult.ok) {
    verdict = { color: "amber-block", label: `Blocked (${lastResult.status}) — nothing reached the backend` };
  } else if (lastSubmission) {
    if (lastSubmission.pii_warning) {
      verdict = { color: "amber", label: `Flagged: ${lastSubmission.pii_warning}` };
    } else if (/\d{3}-\d{2}-\d{4}|E-\d{5}/.test(lastSubmission.message)) {
      verdict = { color: "red", label: "PII reached the backend" };
    } else {
      verdict = { color: "green", label: "Clean" };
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

          <div className="preview">
            <div className="preview-label">Payload leaving the browser (preview)</div>
            <div className="preview-text">{highlightedPreview}</div>
            <div className="legend">
              <span className="pii-raw legend-swatch" /> raw PII &nbsp;
              <span className="pii-redacted legend-swatch" /> Rampart would redact this
              <br />
              Shown by type only (e.g. <code>[GIVEN_NAME]</code>) while you type - the actual
              numbered placeholder (<code>[GIVEN_NAME_3]</code>) is only minted on Submit.
            </div>
          </div>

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
              <div className="preview-label">Reply from backend — over the wire</div>
              <div className="preview-text">{highlightPlaceholders(replyRaw)}</div>
              <div className="preview-label reply-label-second">Shown to you — after Rampart's reveal()</div>
              <div className="preview-text">{highlightRevealed(replyRaw, replySpans)}</div>
              <div className="legend">
                <span className="pii-redacted legend-swatch" /> placeholder, as sent over the wire &nbsp;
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
          <div className="log-tail" ref={logRef}>
            {logLines.length === 0 && <div className="log-line log-info">(waiting for gateway logs…)</div>}
            {logLines.map((line, i) => (
              <div
                key={i}
                className={
                  "log-line " +
                  (line.includes(" WARN ") ? "log-warn" : line.includes(" ERROR ") ? "log-error" : "log-info")
                }
              >
                {line}
              </div>
            ))}
          </div>
        </section>

        <section className="panel">
          <div className="panel-header">
            <h2>Backend</h2>
          </div>
          <div className={`verdict verdict-${verdict.color}`}>{verdict.label}</div>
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
        </section>
      </main>

      <footer className="footer">All data on this page is fake. Nothing here is a real person's information.</footer>
    </div>
  );
}
