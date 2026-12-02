# PII Defense-in-Depth — live demo stack

A local Docker Compose stack for a 5–10 minute demo of PII handling at three
layers: **browser** (Rampart, on-device), **middleware** (Microsoft
Presidio, behind a custom gateway), and **backend** (deliberately
unfiltered). [Gatus](https://gatus.io) monitors every service; one browser
page drives the whole demo.

```
[Frontend: Rampart form] → [Middleware: privacy-gateway + Presidio] → [Backend: inbox]
          ↓                              ↓                                ↓
                           Gatus health badge under each panel
```

It's a round trip, not just one-way redaction: the backend's reply only ever
sees (and only ever echoes back) placeholders - Rampart's `[GIVEN_NAME_1]`,
`[SSN_1]` style tokens, or Presidio's `<ENTITY_TYPE>` tokens. The Frontend
panel shows that reply twice: once exactly as it crossed the network, and
once after the browser's Rampart guard looks its own placeholders up in its
local session table and swaps the real values back in for display - a
lookup that, like the redaction itself, never leaves the browser. Presidio's
`<ENTITY_TYPE>` tokens are not in that table and are never swapped back:
Presidio's anonymization is one-way and server-side, Rampart's is two-way
and client-side. That contrast is most of the point of running them
side by side.

## Prerequisites

- Docker + Docker Compose v2 (`docker compose version`)
- ~3 GB of disk for images/models (Presidio's `en_core_web_lg` spaCy model
  is the bulk of it); first build/pull can take several minutes depending
  on your connection
- Nothing else — the stack is fully offline once images and models are
  pulled. No cloud services, no API keys.

## Run it

```bash
docker compose up --build
```

Then open **http://localhost:8080**.

| Service | URL |
|---|---|
| Demo page | http://localhost:8080 |
| privacy-gateway | http://localhost:8081 |
| presidio-analyzer | http://localhost:8082 |
| presidio-anonymizer | http://localhost:8083 |
| presidio-image-redactor (custom wrapper) | http://localhost:8084 |
| backend-api | http://localhost:8085 |
| Gatus | http://localhost:8086 |
| Dozzle (full log view) | http://localhost:8087 |
| demo-control | http://localhost:8088 (localhost-only) |

To reset back to scenario 1 (clears the inbox, stops Presidio, resets the
attachment policy to `warn`):

```bash
make reset
```
then reload the demo page (the Rampart toggle lives in browser state, so a
reload is the only way to clear it — it defaults to OFF).

## Demo script

Run the scenarios **in order** using only the buttons on the demo page.
Each one sets Rampart, the Presidio containers, and the attachment policy
in a single click.

### 1 · No tooling
Rampart OFF, Presidio stopped, no attachment.
**Say:** "This is the baseline — nothing between the user and the backend."
**Expect:** the raw message (name, DOB, SSN, employee ID) lands in the
backend inbox untouched. The `presidio-analyzer` Gatus badge is red/DOWN.

### 2 · Rampart only
Rampart ON, Presidio still stopped.
**Say:** "Rampart runs entirely in the browser — no network call, no
server to trust. It catches the standard stuff."
**Expect:** name and SSN are redacted client-side before the payload ever
leaves the browser. **DOB and Employee ID are not in Rampart's label set**
(no date-of-birth or employee-ID entity type), so both still leak through
to the backend — point that out explicitly, it's the setup for scenario 3.

### 3 · Rampart + Presidio
Rampart ON, Presidio started.
**Say:** "Now the gateway is in the loop. It layers a custom
`EMPLOYEE_ID` recognizer on top of Presidio's defaults."
**Expect:** the gateway's `/analyze` call catches `EMPLOYEE_ID` via the
custom recognizer, and `DATE_TIME` via Presidio's own default recognizer
(the DOB that both Rampart and a plain regex might miss), anonymizes
everything, and the backend receives a fully clean message. The log tail
in the Middleware panel shows the catch.
**Then point at the reply.** Scroll to "Reply from backend" in the
Frontend panel: over the wire it's all placeholders
(`[GIVEN_NAME_1]`, `[SSN_1]`, `<DATE_TIME>`, `<EMPLOYEE_ID>`) - the backend
never saw a real name or SSN to echo back. "Shown to you" swaps
`[GIVEN_NAME_1]`/`[SSN_1]` back to the real values, but leaves
`<DATE_TIME>`/`<EMPLOYEE_ID>` alone. That's the tell: Rampart's
placeholders are reversible locally because the mapping lives in the
browser tab; Presidio's anonymization is one-way, so there is nothing to
reverse even if you wanted to.

### 4 · Attachment passes (warn)
Rampart ON, Presidio running, sample ID-card image attached, policy = `warn`.
**Say:** "Images go through a different path — OCR, not an NER model —
and OCR is noisier. We default this to **warn**, not block, because a
false positive shouldn't silently eat someone's attachment."
**Expect:** text is clean as in scenario 3; the image is forwarded
as-is but tagged with an `X-PII-Warning` header; the backend panel shows
an amber flag naming the entity types found (name, SSN) in the image.

### 5 · Attachment rejected (block)
Same as 4, but policy = `block`.
**Say:** "Flip one switch and the same detection becomes a hard stop."
**Expect:** the gateway returns `422` with the detected entity types; the
backend receives nothing at all for this submission.

## What each service does

- **frontend** — static Vite/React app (served by nginx) using
  [`@nationaldesignstudio/rampart`](https://www.npmjs.com/package/@nationaldesignstudio/rampart)
  in the browser (ONNX, on-device). Shows the outgoing payload with raw PII
  highlighted red and Rampart's placeholders highlighted blue.
- **privacy-gateway** — every submission's only path to the backend. Calls
  `presidio-analyzer` (with an ad-hoc `EMPLOYEE_ID` pattern recognizer,
  `E-\d{5}`) then `presidio-anonymizer` for text; calls
  `presidio-image-redactor`'s `/analyze` route for image attachments.
  Enforces the runtime-switchable attachment policy (`warn`|`block` via
  `POST /policy`) and fails **open** by default if Presidio is unreachable
  (`FAIL_MODE=open|closed`) — logging `no middleware: forwarding
  unfiltered` when it does. Streams its own logs over SSE at
  `/logs/stream`.
- **presidio-analyzer / presidio-anonymizer** — official Microsoft images,
  unmodified.
- **presidio-image-redactor** — see "Honest limits" below: this is a thin
  Flask wrapper we build on top of the official `presidio-image-redactor`
  pip package, not the official container, because the official container
  only exposes a `/redact` route that returns a redacted image, not which
  entity types it found. We add `/analyze` for that.
- **backend-api** — no PII filtering at all. Stores whatever it's sent, in
  memory. It exists to show what reaches "the business logic" when the
  layers upstream do or don't catch something. It also sends a reply, the
  way a real backend would - and can only echo back whatever it was given
  (still-placeholdered text if Rampart or Presidio touched it), which is
  what drives the reveal() round trip shown in the Frontend panel.
- **gatus** — polls `frontend`, `privacy-gateway`, `presidio-analyzer`, and
  `backend-api` every 5s. The demo page embeds its badge SVGs.
- **dozzle** — read-only Docker-socket log viewer for all containers, in a
  separate tab, for when you want to show the raw log stream instead of the
  curated tail in the Middleware panel.
- **demo-control** — starts/stops the Presidio containers from the browser
  via the Docker socket. **Demo shortcut only, bound to `127.0.0.1`.**
  Mounting the Docker socket is equivalent to root on the host — never do
  this in anything but a disposable local demo.

## Honest limits

- **Rampart and Presidio are both probabilistic.** They will miss some
  PII and will occasionally flag things that aren't PII. Don't treat
  either as a guarantee.
- **Client-side redaction (Rampart) does not replace server-side
  controls.** It reduces what a browser sends on the happy path, but it
  runs on code the user's own browser executes — it can be bypassed by
  anyone who controls the client (a modified extension, dev tools, a
  non-browser client hitting the gateway directly). Scenario 3 is the
  point: the gateway re-checks everything regardless of what the browser
  claims it already did.
- **`warn` vs. `block` is this demo's gateway logic, not a Presidio
  feature.** Presidio only detects and anonymizes; the policy decision and
  the `X-PII-Warning` header are code we wrote in `privacy-gateway`.
- **The image-redactor service isn't the unmodified official container**
  (see above) — it's the official pip package with a thin `/analyze` route
  added, because the public REST image doesn't expose entity types, only
  a redacted image.
- **OCR quality varies with image quality.** The bundled sample
  (`samples/id_scan.png`) is a clean, high-contrast synthetic card
  specifically so OCR works reliably in a live demo — real-world scans
  (phone photos, low light, skew) will miss more.

## Troubleshooting

- **First `docker compose up` is slow.** `presidio-image-redactor` builds
  a spaCy model (`en_core_web_lg`, ~500 MB) from scratch; `frontend`
  downloads Rampart's ONNX model via the `@huggingface/transformers`
  dependency at build time. Subsequent runs use Docker's layer cache and
  are fast.
- **Gatus badge lag.** Gatus polls every 5s and the demo page re-fetches
  badge images every 3s, so a state change (stopping Presidio) can take up
  to ~8-10s to show as red. This is expected, not a bug — call it out
  during scenario 1.
- **OCR missed the SSN/name in the sample image.** Regenerate it with
  `python3 samples/generate_id_scan.py` (requires Pillow) — this
  regenerates a clean, high-contrast version, which fixes most OCR misses
  caused by a corrupted or re-compressed copy of the PNG.
- **Rampart toggle didn't reset after `make reset`.** Expected — see the
  note under "Run it". Reload the page.
- **Everything says "nothing found" even in scenario 1.** Check that your
  sample message in the Frontend panel still matches
  `samples/generate_id_scan.py`'s fixture text — editing the textarea
  changes what's actually submitted.

## Stretch: managed-cloud equivalents

| Layer | This demo | AWS equivalent | Azure equivalent |
|---|---|---|---|
| Browser/client | Rampart (on-device ONNX) | — (no direct AWS equivalent; this is the point of client-side redaction) | — |
| Middleware/text | Presidio analyzer+anonymizer | Amazon Comprehend PII detection / Bedrock Guardrails | Azure AI Language PII detection |
| Middleware/images | Presidio image-redactor (OCR) | Comprehend + Textract, composed manually | Azure AI Language PII detection for documents (PDF/DOCX; image OCR via Azure AI Vision + Language) |

All data used in this demo (`samples/id_scan.png`, the sample name/SSN/DOB/
employee ID) is fabricated.
