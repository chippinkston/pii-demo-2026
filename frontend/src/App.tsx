import { useEffect, useMemo, useRef, useState } from "react";
import {
  openLogStream,
  setAttachmentPolicy,
  startPresidio,
  stopPresidio,
  submit,
  type Submission,
} from "./api";
import { BACKEND_URL } from "./config";
import GatusBadge from "./components/GatusBadge";
import { detectSpans, protectText, revealSpans, type RevealedSpan } from "./rampart";
import type { ScrubResult, Span } from "@nationaldesignstudio/rampart";

const SAMPLE_MESSAGE =
  "Hi, I'm Jane Doe — DOB 04/12/1981, SSN 123-45-6789. Employee ID E-88213 if you need it.";
const SAMPLE_NAME = "Jane Doe";
const SAMPLE_ATTACHMENT_URL = "/samples/id_scan.png";

type AttachmentPolicy = "warn" | "block";

interface Scenario {
  id: number;
  title: string;
  rampart: boolean;
  presidio: "stop" | "start";
  attachment: boolean;
  policy: AttachmentPolicy | null;
  expect: string;
}

const SCENARIOS: Scenario[] = [
  {
    id: 1,
    title: "1 · No tooling",
    rampart: false,
    presidio: "stop",
    attachment: false,
    policy: null,
    expect: "All PII reaches the backend. Gatus shows presidio DOWN.",
  },
  {
    id: 2,
    title: "2 · Rampart only",
    rampart: true,
    presidio: "stop",
    attachment: false,
    policy: null,
    expect: "Name/DOB/SSN redacted in the browser; Employee ID leaks through.",
  },
  {
    id: 3,
    title: "3 · Rampart + Presidio",
    rampart: true,
    presidio: "start",
    attachment: false,
    policy: null,
    expect: "Presidio catches the Employee ID; backend receives clean text.",
  },
  {
    id: 4,
    title: "4 · Attachment passes",
    rampart: true,
    presidio: "start",
    attachment: true,
    policy: "warn",
    expect: "Text is clean; image is forwarded with a warning (amber flag).",
  },
  {
    id: 5,
    title: "5 · Attachment rejected",
    rampart: true,
    presidio: "start",
    attachment: true,
    policy: "block",
    expect: "Gateway returns 422; backend receives nothing.",
  },
];

const PLACEHOLDER_RE = /\[[A-Z_]+_\d+\]/g;

function highlightRaw(text: string, spans: { start: number; end: number }[]) {
  if (spans.length === 0) return [text];
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  const parts: (string | JSX.Element)[] = [];
  let cursor = 0;
  sorted.forEach((s, i) => {
    if (s.start > cursor) parts.push(text.slice(cursor, s.start));
    parts.push(
      <mark className="pii-raw" key={`raw-${i}`}>
        {text.slice(s.start, s.end)}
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
  const [rampartReady, setRampartReady] = useState(false);
  const [activeScenario, setActiveScenario] = useState<number | null>(null);

  const [name, setName] = useState(SAMPLE_NAME);
  const [message, setMessage] = useState(SAMPLE_MESSAGE);
  const [attachment, setAttachment] = useState<File | null>(null);
  const [protectResult, setProtectResult] = useState<ScrubResult | null>(null);
  const [rawSpans, setRawSpans] = useState<Span[]>([]);

  const [policy, setPolicy] = useState<AttachmentPolicy>("warn");
  const [submitting, setSubmitting] = useState(false);
  const [lastResult, setLastResult] = useState<{ ok: boolean; status: number; body: any } | null>(null);
  const [replyRaw, setReplyRaw] = useState<string | null>(null);
  const [replySpans, setReplySpans] = useState<RevealedSpan[]>([]);

  const [logLines, setLogLines] = useState<string[]>([]);
  // Set directly from each /submit response - never polled. Keeps the
  // network tab showing exactly one request per demo action instead of a
  // recurring background fetch.
  const [lastSubmission, setLastSubmission] = useState<Submission | null>(null);
  const [badgeTick, setBadgeTick] = useState(0);

  const logRef = useRef<HTMLDivElement>(null);

  // Warm up the Rampart classifier in the background as soon as the page
  // loads, so the first "protect" call in the demo isn't the slow one.
  useEffect(() => {
    protectText("warmup").then(() => setRampartReady(true));
  }, []);

  // Recompute the "payload leaving the browser" preview whenever the
  // message changes. We always run Rampart's detector (it's free/local) so
  // we can show *what would be caught* even with the toggle off.
  useEffect(() => {
    let cancelled = false;
    protectText(message).then((res) => {
      if (!cancelled) setProtectResult(res);
    });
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

  // This still causes a recurring request per badge (image reload, not
  // fetch/XHR) - that's intentional, it's how the Gatus badges show a
  // container going down/up within ~10s. See GatusBadge and the
  // "Troubleshooting" section in README.md.
  useEffect(() => {
    const id = setInterval(() => setBadgeTick((t) => t + 1), 3000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [logLines]);

  const outgoingText = rampartEnabled && protectResult ? protectResult.text : message;
  const highlightedPreview = useMemo(() => {
    return rampartEnabled ? highlightPlaceholders(outgoingText) : highlightRaw(outgoingText, rawSpans);
  }, [outgoingText, rawSpans, rampartEnabled]);

  async function runScenario(scenario: Scenario) {
    setActiveScenario(scenario.id);
    setRampartEnabled(scenario.rampart);
    setLastResult(null);
    setReplyRaw(null);
    setReplySpans([]);

    if (scenario.presidio === "start") {
      await startPresidio();
    } else {
      await stopPresidio();
    }

    if (scenario.policy) {
      setPolicy(scenario.policy);
      await setAttachmentPolicy(scenario.policy);
    }

    if (scenario.attachment) {
      const resp = await fetch(SAMPLE_ATTACHMENT_URL);
      const blob = await resp.blob();
      setAttachment(new File([blob], "id_scan.png", { type: "image/png" }));
    } else {
      setAttachment(null);
    }
  }

  async function handlePolicyChange(next: AttachmentPolicy) {
    setPolicy(next);
    await setAttachmentPolicy(next);
  }

  async function handleSubmit() {
    setSubmitting(true);
    setReplyRaw(null);
    setReplySpans([]);
    try {
      const outgoing = rampartEnabled && protectResult ? protectResult.text : message;
      const result = await submit(name, outgoing, attachment);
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
        <h1>PII Defense-in-Depth</h1>
        <p className="subtitle">
          Browser (Rampart) → Middleware (Presidio) → Backend, with Gatus watching every hop.
        </p>
        <div className="scenario-bar">
          {SCENARIOS.map((s) => (
            <button
              key={s.id}
              className={activeScenario === s.id ? "scenario-btn active" : "scenario-btn"}
              onClick={() => runScenario(s)}
              title={s.expect}
            >
              {s.title}
            </button>
          ))}
        </div>
        {activeScenario && (
          <p className="scenario-expect">
            Expected: {SCENARIOS.find((s) => s.id === activeScenario)?.expect}
          </p>
        )}
      </header>

      <main className="panels">
        <section className="panel">
          <div className="panel-header">
            <h2>Frontend</h2>
            <GatusBadge endpoint="frontend" refreshKey={badgeTick} />
          </div>
          <label className="toggle-row">
            <input
              type="checkbox"
              checked={rampartEnabled}
              onChange={(e) => setRampartEnabled(e.target.checked)}
            />
            Rampart {rampartEnabled ? "ON" : "OFF"} {!rampartReady && "(loading model…)"}
          </label>

          <label>
            Name
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </label>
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
          {attachment && <div className="attachment-name">📎 {attachment.name}</div>}

          <div className="preview">
            <div className="preview-label">Payload leaving the browser</div>
            <div className="preview-text">{highlightedPreview}</div>
            <div className="legend">
              <span className="pii-raw legend-swatch" /> raw PII &nbsp;
              <span className="pii-redacted legend-swatch" /> Rampart replacement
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
            <GatusBadge endpoint="privacy-gateway" refreshKey={badgeTick} />
            <GatusBadge endpoint="presidio-analyzer" refreshKey={badgeTick} />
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
            <GatusBadge endpoint="backend-api" refreshKey={badgeTick} />
          </div>
          <div className={`verdict verdict-${verdict.color}`}>{verdict.label}</div>
          {lastSubmission ? (
            <div className="submission-card">
              <div>
                <strong>#{lastSubmission.id}</strong> — {lastSubmission.name}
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
