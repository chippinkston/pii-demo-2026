# PII Defense-in-Depth — live demo stack

A local Docker Compose stack for a 5–10 minute demo of PII handling at three
layers: **browser** (Rampart, on-device), **middleware** (Microsoft
Presidio, behind a custom gateway), and **backend** (deliberately
unfiltered). One browser page drives the whole demo.

```
[Frontend: Rampart form] → [Middleware: privacy-gateway + Presidio] → [Backend: inbox]
```

It's a round trip, not just one-way redaction: the backend's reply only ever
sees (and only ever echoes back) placeholders - Rampart's `[GIVEN_NAME_1]`,
`[SSN_1]` style tokens, or Presidio's `<ENTITY_TYPE>` tokens. That reply is
shown twice, split across the two panels on either side of it: the Backend
panel shows it exactly as it crossed the network, and the Frontend panel
shows it after the browser's Rampart guard looks its own placeholders up in
its local session table and swaps the real values back in for display - a
lookup that, like the redaction itself, never leaves the browser. Presidio's
`<ENTITY_TYPE>` tokens are not in that table and are never swapped back:
Presidio's anonymization is one-way and server-side, Rampart's is two-way
and client-side. That contrast is most of the point of running them
side by side.

## Prerequisites

- Docker + Docker Compose v2 (`docker compose version`)
- ~6 GB of disk for images/models (Presidio's `en_core_web_lg` spaCy
  model and the official Presidio images are most of it); first
  build/pull can take several minutes depending on your connection
- No API keys, no cloud service accounts, nothing server-side reaches
  out to the internet after setup. **One exception, browser-side:**
  Rampart's ONNX model (~15 MB) and its WASM runtime (~27 MB) are fetched
  live from `huggingface.co` and `cdn.jsdelivr.net` the first time *each
  browser* loads the frontend or Rampart Lab - verified by inspecting the
  Cache Storage entries, not assumed. It's cached afterward (per
  browser/device, via the Cache API - clearing site data forces a
  re-download), but every new browser or device needs that ~40 MB and a
  working path to those two hosts at least once. This isn't optional or
  configurable without forking Rampart to serve the model from
  somewhere else.

## Run it

```bash
docker compose up --build
```

Then open **http://localhost:8080** - that's the only port you need. The
`edge` container path-routes everything else internally (see "What each
service does" below), so the same stack works unmodified from any other
device or behind any reverse proxy: just point at whatever host/port you
published `edge` on instead of `localhost:8080`.

| Service | URL |
|---|---|
| Demo page | http://localhost:8080 |
| Rampart Lab (standalone Rampart test bench) | http://localhost:8080/rampart-lab/ |
| presidio-analyzer (direct, debugging only) | http://localhost:8082 |
| presidio-anonymizer (direct, debugging only) | http://localhost:8083 |
| presidio-image-redactor, custom wrapper (direct, debugging only) | http://localhost:8084 |
| Dozzle (full log view) | http://localhost:8087 |

> **Don't edit these ports or `docker-compose.yml`'s `container_name`s to
> match a specific deployment.** This repo is vendored as-is into at least
> one other environment that overrides both in its own copy - changing the
> defaults here breaks that sync and has already caused a real regression
> once. If you need deployment-specific values, use a
> `docker-compose.override.yml` locally instead of editing this file.

`privacy-gateway`, `backend-api`, `frontend`, and `rampart-lab` are no longer
published directly - they're internal-only, reached exclusively through
`edge`.

To reset back to scenario 1 (clears the inbox, routes straight to the
backend, resets the attachment policy to `warn`):

```bash
make reset
```
then reload the demo page: Rampart's on/off state lives only in browser
state, so a reload is the only way to clear it back to OFF.

## Demo script

There are no preset scenario buttons - every control is a direct toggle,
so you drive the story yourself:

- **Rampart ON/OFF** — click the badge in the Frontend panel's header.
- **Presidio ON/OFF** — click the badge in the Middleware panel's header.
  Presidio's containers are always running for the whole stack's
  lifetime; this badge flips `privacy-gateway`'s own `MIDDLEWARE` flag,
  not the containers. (An earlier version of this demo actually
  stopped/started the Presidio containers per scenario; that was dropped
  because stopping a container and immediately hitting it is racy — a
  container mid-restart can look up or down depending on exact timing,
  which showed up as the demo intermittently "leaking" on repeat runs.
  The flag is deterministic.)
- **Attachment policy** — the `warn`/`block` pills in the Middleware panel.
- **Attachment** — "Choose File", or click "Use sample ID card" to attach
  the bundled fake ID (`samples/id_scan.png`) with one click.

Walk through the same five beats as before, just by clicking the toggles
directly instead of a preset button:

### 1 · No tooling
Rampart OFF, Presidio OFF, no attachment. Submit.
**Say:** "This is the baseline — nothing between the user and the backend."
**Expect:** the raw message (name, DOB, SSN, employee ID) lands in the
backend inbox untouched. The Middleware panel's "Received from Frontend" and
"Sent to Backend" blocks are identical - nothing changed in transit. The
browser console shows `no middleware: forwarding unfiltered` — Presidio was
never called.

### 2 · Rampart only
Click Rampart ON (leave Presidio OFF). Submit.
**Say:** "Rampart runs entirely in the browser — no network call, no
server to trust. It catches the standard stuff."
**Expect:** name and SSN are redacted client-side before the payload ever
leaves the browser. **DOB and Employee ID are not in Rampart's label set**
(no date-of-birth or employee-ID entity type), so both still leak through
to the backend — point that out explicitly, it's the setup for scenario 3.

### 3 · Rampart + Presidio
Click Presidio ON too (Rampart stays ON). Submit.
**Say:** "Now the gateway is in the loop. It layers a custom
`EMPLOYEE_ID` recognizer on top of Presidio's defaults."
**Expect:** the gateway's `/analyze` call catches `EMPLOYEE_ID` via the
custom recognizer, and `DATE_TIME` via Presidio's own default recognizer
(the DOB that both Rampart and a plain regex might miss), anonymizes
everything, and the backend receives a fully clean message. Compare the
Middleware panel's "Received from Frontend" (Rampart's placeholders only)
against "Sent to Backend" (Presidio's `<ENTITY_TYPE>` tokens added on top) to
show the gateway's own catch; the browser console has the same detail as a
log line.
**Then point at the reply**, which is split across the last two panels: the
Backend panel's "Reply sent back — over the wire" shows it's all
placeholders (`[GIVEN_NAME_1]`, `[SSN_1]`, `<DATE_TIME>`, `<EMPLOYEE_ID>`) -
the backend never saw a real name or SSN to echo back. The Frontend panel's
"Reply from backend — after Rampart's reveal()" swaps `[GIVEN_NAME_1]`/
`[SSN_1]` back to the real values, but leaves `<DATE_TIME>`/`<EMPLOYEE_ID>`
alone. That's the tell: Rampart's placeholders are reversible locally
because the mapping lives in the browser tab; Presidio's anonymization is
one-way, so there is nothing to reverse even if you wanted to.

### 4 · Attachment passes (warn)
Click "Use sample ID card" (Rampart ON, Presidio ON, policy already
`warn`). Submit.
**Say:** "Images go through a different path — OCR, not an NER model —
and OCR is noisier. We default this to **warn**, not block, because a
false positive shouldn't silently eat someone's attachment."
**Expect:** text is clean as in scenario 3; the image is forwarded
as-is but tagged with an `X-PII-Warning` header; the backend panel shows
an amber flag naming the entity types found (name, SSN) in the image.

### 5 · Attachment rejected (block)
Click the `block` pill (everything else unchanged). Submit again (same
attachment is still selected).
**Say:** "Flip one switch and the same detection becomes a hard stop."
**Expect:** the gateway returns `422` with the detected entity types; the
backend receives nothing at all for this submission.

## What each service does

- **edge** — thin nginx reverse proxy, the only container with a published
  port. Path-routes browser requests to every other service by Docker
  service name (`/api/gateway/` → privacy-gateway, `/api/backend/` →
  backend-api, `/rampart-lab/` → rampart-lab, everything else → frontend) -
  see [`edge/nginx.conf`](edge/nginx.conf). This is what lets the whole
  stack be reachable from a different device or behind a reverse proxy on
  any domain without touching any other service's config - only `edge`'s
  own published port (or the proxy host in front of it) ever changes.
- **frontend** — static Vite/React app (served by nginx) using
  [`@nationaldesignstudio/rampart`](https://www.npmjs.com/package/@nationaldesignstudio/rampart)
  in the browser (ONNX, on-device). While Rampart is ON, shows the outgoing
  payload with the spans it would redact highlighted blue; that preview is
  hidden entirely when Rampart is OFF, since there's nothing it's doing to
  preview.
- **privacy-gateway** — every submission's only path to the backend. Calls
  `presidio-analyzer` (with an ad-hoc `EMPLOYEE_ID` pattern recognizer,
  `E-\d{5}`) then `presidio-anonymizer` for text; calls
  `presidio-image-redactor`'s `/analyze` route for image attachments.
  Two independent runtime switches: `MIDDLEWARE` (`on`|`off` via
  `POST /middleware`) decides whether Presidio is called at all - "off"
  is a deterministic bypass, logging `no middleware: forwarding
  unfiltered`, used for scenarios 1-2; the attachment policy
  (`warn`|`block` via `POST /policy`) only applies when middleware is on.
  Separately, `FAIL_MODE=open|closed` controls what happens if Presidio is
  genuinely unreachable *despite* `MIDDLEWARE=on` (a real outage, logged as
  `presidio unreachable: forwarding unfiltered (fail-open)`) - rare in
  practice now that nothing intentionally stops the Presidio containers.
  Streams its own logs over SSE at `/logs/stream`; the frontend relays each
  line straight into the browser console (prefixed `[privacy-gateway]`)
  rather than rendering a second, in-page log viewer next to the devtools
  one.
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
- **dozzle** — read-only Docker-socket log viewer for all containers, in a
  separate tab, for when you want to show the raw log stream for a service
  instead of the privacy-gateway tail in the browser console.
- **rampart-lab** — standalone Rampart test bench, linked from the demo
  page's header ("Open Rampart Lab"). No gateway, no backend - just a
  textarea and Rampart's own detection pipeline, with confidence scores
  visible at every stage. See [rampart-lab/README.md](rampart-lab/README.md).

## Honest limits

- **Rampart and Presidio are both probabilistic.** They will miss some
  PII and will occasionally flag things that aren't PII. Don't treat
  either as a guarantee.
- **Rampart's NER model can silently delete real content, not just PII -
  a worse failure mode than under- or over-redaction.** Use
  [`rampart-lab/`](rampart-lab/) to explore this yourself - it has preset
  buttons for every case below, live scores, and shows the pre-merge NER
  span next to the final `protect()` output so you can see exactly where
  a bug does or doesn't survive to the final text (the two don't always
  agree - see below). All claims here are verified against actual
  `protect()` output, not just the pre-merge span (an earlier pass at
  this writeup wasn't, and overstated how many variants caused real
  content loss - see git history if curious).

  Confirmed, severe, deterministic repro:
  ```
  in:  "Hi, I'm Bob Doe. DOB 04/12/1981.  My daughter is Becka Doe, and my son is Bobby Doe"
  out: "Hi, [GIVEN_NAME_2] [SURNAME_1], and my son is [GIVEN_NAME_1] [SURNAME_1]"
  ```
  "I'm Bob Doe. DOB 04/12/1981.  My daughter is Becka" - three clauses,
  38 characters - collapses into a *single* `GIVEN_NAME` span (confidence
  0.82) that `protect()` replaces with one placeholder pair. The raw
  token classifier (`aggregation_strategy: "none"`) shows why: the model
  itself only tags a handful of isolated word-tokens; Rampart's own
  span-merging logic is what bridges the gap between two *different*
  people's names into one entity (their docs describe this merge
  behavior as "particle-rescue" for fragmented compound names like
  `Thanh-Nghiem Quoc-Bao` - it isn't checking whether the gap is a
  hyphen inside one name or an entire unrelated clause about someone
  else). `"REF 04/12/1981"` reproduces the identical pattern - it isn't
  specific to the `DOB` label.

  The trigger is a **short field-label immediately before a
  slash-separated value** (date-shaped, specifically) before a second
  name later in the message. Natural phrasing of the same date (`"My
  birthday is 04/12/1981"`) does not trigger it, and neither does a
  short label before a *plain* number (`"REF 12345"`).

  A heuristic-masked sentinel earlier in the text (`[SSN]`,
  `[CREDIT_CARD]`, `[EMAIL]`) triggers the *same* oversized NER span, but
  usually - not always - survives being dropped by `mergeSpans()`: the
  heuristic span (always confidence 1.0) is often fully contained inside
  the bad NER span and "wins" on score, so the whole bad span gets
  discarded rather than applied, and the names next to it just go
  unredacted (a miss, not a deletion). One variant still showed a
  smaller, partial deletion (a single trailing surname silently dropped)
  - this interaction is inconsistent and worth your own testing, not
  something to treat as reliably "safe."
- **Rampart also misclassifies arbitrary-looking 5-digit numbers as
  `ZIP_CODE`** - confirmed via actual `protect()` output, not just the
  NER span. Because `ZIP_CODE` is in Rampart's default *keep* list,
  anything misclassified into it is **not** redacted and the output is
  byte-for-byte unchanged. Reliable repros: `"My PIN is 88213."`
  (confidence 0.94) and `"The confirmation code is 88213."` (0.96) both
  pass through untouched; our own sample message's `"Employee ID
  E-88213"` (0.79) similarly survives in scenario 2 - not because it's
  recognized as an employee ID. It's inconsistent, not a blanket rule:
  the identical template with `12345` instead of `88213` doesn't trigger
  it, and a phone extension (`"... ext. 12345"`) doesn't either. Don't
  rely on a specific phrasing *not* triggering this; default-keep-list
  membership is doing a lot of the "it's not PII" work here, over a
  fairly shaky detector.
- **A third, distinct bug: the raw NER model folds a leading contraction
  into the name span, before any of Rampart's own merge logic runs.**
  Confirmed at the pre-merge NER layer (`rampart-lab`'s "NER SPANS (MODEL,
  BEFORE MERGE)" panel shows the same oversized span the final
  `protect()` output uses - this isn't a merge-bridging artifact like the
  bug above, it's the model's own first-pass tagging):
  ```
  in:  "Hi, I'm Bob Doe."
  out: "Hi, [GIVEN_NAME_1]."
  ```
  The entire `I'm Bob Doe` is tagged as one `GIVEN_NAME` span (confidence
  0.77) - not just `Bob Doe`. Isolated the trigger to the contraction
  itself: `"Hi, my name is Bob Doe."` tags `Bob` and `Doe` as two separate,
  correctly-scored spans (0.997 / 0.58) with no contraction nearby to
  fold in. Doesn't change what gets redacted in this case (the whole
  thing was going to be redacted either way), but it does mean the
  placeholder's "reveal" swaps back `I'm Bob Doe` verbatim, including a
  word that was never PII - a correctness smell worth knowing about even
  though it doesn't leak anything here. `rampart-lab`'s "natural date
  phrasing" preset demonstrates this live.
- **A fourth, distinct bug: subword-boundary truncation, which splices
  the placeholder mid-word.** Found via an entirely ordinary sentence - a
  family description, nothing adversarial about it - that happens to
  combine this bug with the span-merge bug above into the worst output
  we've seen:
  ```
  in:  "My name is Bob Random, I was born in 1980-04-01.  My wife decided
        to keep her maiden name of 'Random', so she goes by Hellen
        Random-Random.  Our son is Bob Random II and our daughter (Helen)
        takes after her mom, and is Helen Random-Random"
  out: "My name is [GIVEN_NAME_2]om, I was born in 1980-04-01.  My wife
        decided to keep her maiden name of 'Random', so she goes by
        Hellen Random-Random.  Our son is [GIVEN_NAME_1]om-Random"
  ```
  The raw spans show exactly why: the tokenizer splits "Random" into
  "Rand" + "##om", the model tags "Rand" as `B-GIVEN_NAME` but never
  tags the "##om" continuation piece, and the span's end offset is
  computed only from tagged subword pieces - so it stops mid-word,
  *every time "Random" is the last word of a tagged name*. `protect()`
  then splices the placeholder in and leaves "om" dangling right after
  it (`[GIVEN_NAME_2]om`). This is a different, more fundamental failure
  than the earlier offset-corruption example (`E-88213` →
  `[DRIVERS_LICENSE_1]mployee`, which resembles the title of an
  already-*closed* GitHub issue on NER offset recovery and may be a
  regression) - that one looked like a one-off projection bug; this one
  is systematic for any name ending in a word the tokenizer splits. The
  same message also triggers the span-merge bug from above a second
  time, over an even wider gap - "and our daughter (Helen) takes after
  her mom, and is Helen Rand" vanishes entirely between the son's and
  daughter's names - and a new ZIP_CODE false positive: "04-01" from the
  ISO-format birthdate gets tagged `ZIP_CODE` (0.985) and is therefore
  kept untouched in the output.

  **Run the same "family description" message through Presidio alone**
  (Rampart off, middleware on) and it parses cleanly: every name tagged
  correctly as `<PERSON>` (`Bob Random`, `Hellen Random-Random`, `Bob
  Random II`, `Helen`, `Helen Random-Random`), the ISO date correctly
  caught as `<DATE_TIME>` instead of misread as a ZIP code, no mid-word
  splicing, no clause swallowed. The only miss is the standalone quoted
  `'Random'` (the maiden name mentioned alone) - far more defensible than
  any of Rampart's failures above. At this point the honest framing
  isn't "two layers are better than one," it's closer to **"we don't
  trust Rampart's current model yet, and Presidio is what actually
  covers this ground."**

  That framing has one sharp edge, though: it only holds when Rampart is
  bypassed entirely. Feed Presidio the *already-Rampart-mangled* version
  of the same message (Rampart on, then Presidio on, matching what
  actually happens end-to-end in scenario 3) and it still correctly
  tags `Hellen Random-Random` and `<DATE_TIME>` in what's left - but
  `"...and our daughter (Helen) takes after her mom, and is Helen
  Random-Random"` is simply never there for Presidio to analyze, because
  Rampart already deleted it client-side before the message left the
  browser. Presidio cannot recover data that never arrives. The
  layers in this demo are not "more detection is always safer" - they're
  order-sensitive: a correct server-side layer cannot undo damage an
  earlier, broken client-side layer already did.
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
- **Placeholder numbers (`[GIVEN_NAME_2]`, `[SSN_1]`) don't necessarily
  count left-to-right, and only exist after Submit.** `guard.protect()`
  doesn't just detect PII, it *writes* a new counter into Rampart's
  session table for every distinct value it's given, so calling it on
  every keystroke (for a live preview) would mint real, numbered
  placeholders for partial text you never actually sent. The live preview
  in the Frontend panel therefore only ever shows the entity *type*
  (`[GIVEN_NAME]`, no number) via the non-mutating `detectSpans()`; the
  one real `protect()` call happens exactly once, in `handleSubmit`, for
  the final text that's actually submitted. Within that one call, Rampart
  applies spans right-to-left internally, so a name earlier in the
  sentence can end up with a *higher* number than one later in it - that
  part is Rampart's own ordering, not a bug.

## Troubleshooting

- **First `docker compose up` is slow.** `presidio-image-redactor` builds
  a spaCy model (`en_core_web_lg`, ~500 MB) from scratch; `frontend`
  downloads Rampart's ONNX model via the `@huggingface/transformers`
  dependency at build time. Subsequent runs use Docker's layer cache and
  are fast.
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
