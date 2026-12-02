"""privacy-gateway: the one place every submission is required to pass
through on its way from the frontend to backend-api.

Responsibilities:
  - run submitted text through presidio-analyzer + presidio-anonymizer
    (with an ad-hoc EMPLOYEE_ID recognizer layered on top of the defaults)
  - run submitted image attachments through presidio-image-redactor's
    custom /analyze route to find PII in the image
  - enforce the runtime-switchable ATTACHMENT_POLICY (warn|block)
  - enforce the runtime-switchable MIDDLEWARE route (on|off, see /middleware)
  - fail open or closed (FAIL_MODE) if Presidio is unreachable despite
    MIDDLEWARE being "on" - a genuine outage, not the demo's "no tooling"
    scenario (see below)
  - stream its own logs over SSE so the demo page can show a live tail

Presidio's containers are always up for the lifetime of the stack - we used
to start/stop them per scenario to simulate "middleware present vs.
absent", but stopping a container and immediately hitting it is racy (the
container can be mid-restart, or Docker can report it running before its
health check passes), which showed up as scenarios flapping between
"caught it" and "leaked" on repeat runs. MIDDLEWARE on/off is a plain
in-process flag instead: "off" skips calling Presidio at all (deterministic,
instant), independent of whether the containers are actually healthy.
FAIL_MODE still exists for the case MIDDLEWARE is "on" but Presidio itself
is genuinely unreachable (a real outage) - that's a different, rarer path
now that nothing intentionally stops the containers.
"""
import asyncio
import json
import logging
import os
import time
from typing import Optional

import httpx
from fastapi import FastAPI, File, Form, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse

ANALYZER_URL = os.environ.get("PRESIDIO_ANALYZER_URL", "http://presidio-analyzer:3000")
ANONYMIZER_URL = os.environ.get("PRESIDIO_ANONYMIZER_URL", "http://presidio-anonymizer:3000")
IMAGE_REDACTOR_URL = os.environ.get("PRESIDIO_IMAGE_REDACTOR_URL", "http://presidio-image-redactor:3000")
BACKEND_URL = os.environ.get("BACKEND_URL", "http://backend-api:8000")
FAIL_MODE = os.environ.get("FAIL_MODE", "open")  # "open" | "closed"

EMPLOYEE_ID_RECOGNIZER = {
    "name": "Employee ID Recognizer",
    "supported_language": "en",
    "patterns": [
        {"name": "employee id (strong)", "regex": r"\bE-\d{5}\b", "score": 0.9}
    ],
    "context": ["employee", "id", "badge"],
    "supported_entity": "EMPLOYEE_ID",
}

# ---------------------------------------------------------------------------
# logging: stdout + in-memory SSE fan-out
# ---------------------------------------------------------------------------
logging.basicConfig(level=logging.INFO, format="%(message)s")
log = logging.getLogger("privacy-gateway")

_subscribers: list[asyncio.Queue] = []


_LOG_METHOD = {"INFO": "info", "WARN": "warning", "ERROR": "error"}


def broadcast(level: str, message: str) -> None:
    line = f"{time.strftime('%H:%M:%S')} {level:<4} {message}"
    getattr(log, _LOG_METHOD.get(level, "info"))(line)
    for q in list(_subscribers):
        try:
            q.put_nowait(line)
        except asyncio.QueueFull:
            pass


app = FastAPI(title="privacy-gateway")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

_state = {
    "attachment_policy": os.environ.get("ATTACHMENT_POLICY", "warn"),
    "middleware": os.environ.get("MIDDLEWARE", "off"),  # "on" | "off"
}
_client = httpx.AsyncClient(timeout=10.0)


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/policy")
def get_policy():
    return {"policy": _state["attachment_policy"], "fail_mode": FAIL_MODE}


@app.post("/policy")
async def set_policy(body: dict):
    policy = body.get("policy")
    if policy not in ("warn", "block"):
        return JSONResponse({"error": "policy must be 'warn' or 'block'"}, status_code=400)
    _state["attachment_policy"] = policy
    broadcast("INFO", f"policy: attachment policy set to {policy}")
    return {"policy": policy}


@app.get("/middleware")
def get_middleware():
    return {"middleware": _state["middleware"]}


@app.post("/middleware")
async def set_middleware(body: dict):
    middleware = body.get("middleware")
    if middleware not in ("on", "off"):
        return JSONResponse({"error": "middleware must be 'on' or 'off'"}, status_code=400)
    _state["middleware"] = middleware
    broadcast("INFO", f"route: middleware set to {middleware}")
    return {"middleware": middleware}


@app.get("/logs/stream")
async def logs_stream():
    q: asyncio.Queue = asyncio.Queue(maxsize=200)
    _subscribers.append(q)

    async def gen():
        try:
            yield "retry: 2000\n\n"
            while True:
                line = await q.get()
                yield f"data: {json.dumps(line)}\n\n"
        finally:
            _subscribers.remove(q)

    return StreamingResponse(gen(), media_type="text/event-stream")


# ---------------------------------------------------------------------------
# text pipeline
# ---------------------------------------------------------------------------
async def analyze_text(text: str) -> list[dict]:
    resp = await _client.post(
        f"{ANALYZER_URL}/analyze",
        json={
            "text": text,
            "language": "en",
            "ad_hoc_recognizers": [EMPLOYEE_ID_RECOGNIZER],
        },
    )
    resp.raise_for_status()
    return resp.json()


async def anonymize_text(text: str, analyzer_results: list[dict]) -> str:
    resp = await _client.post(
        f"{ANONYMIZER_URL}/anonymize",
        json={"text": text, "analyzer_results": analyzer_results, "anonymizers": {}},
    )
    resp.raise_for_status()
    return resp.json()["text"]


async def run_text_pipeline(text: str) -> str:
    """Returns the anonymized text. Raises httpx errors on unreachable
    Presidio so the caller can apply FAIL_MODE.

    Text always goes through analyze+anonymize - there's no warn/block
    policy for text (that only applies to attachments, see submit()), so
    this never contributes to the X-PII-Warning header. A clean result here
    really does mean "nothing left to flag"."""
    results = await analyze_text(text)
    if not results:
        broadcast("INFO", "text: clean, 0 entities")
        return text

    entity_types = sorted({r["entity_type"] for r in results})
    custom_note = " (custom recognizer)" if "EMPLOYEE_ID" in entity_types else ""
    plural = "entity" if len(results) == 1 else "entities"
    broadcast(
        "WARN",
        f"text: {len(results)} {plural} → {', '.join(entity_types)}{custom_note}",
    )
    return await anonymize_text(text, results)


# ---------------------------------------------------------------------------
# image pipeline
# ---------------------------------------------------------------------------
async def analyze_image(filename: str, content: bytes, content_type: str) -> list[dict]:
    files = {"image": (filename, content, content_type or "application/octet-stream")}
    resp = await _client.post(f"{IMAGE_REDACTOR_URL}/analyze", files=files)
    resp.raise_for_status()
    return resp.json()


# ---------------------------------------------------------------------------
# submission endpoint
# ---------------------------------------------------------------------------
@app.post("/submit")
async def submit(
    message: str = Form(...),
    attachment: Optional[UploadFile] = File(None),
):
    middleware = _state["middleware"]

    # --- text --- (always analyze+anonymize when middleware is on; no
    # warn/block policy for text - that only applies to attachments)
    if middleware == "off":
        broadcast("WARN", "no middleware: forwarding unfiltered")
        clean_message = message
    else:
        try:
            clean_message = await run_text_pipeline(message)
        except httpx.HTTPError:
            if FAIL_MODE == "closed":
                broadcast("ERROR", "text: presidio-analyzer/anonymizer unreachable, FAIL_MODE=closed → blocking")
                return JSONResponse(
                    {"error": "privacy middleware unavailable", "fail_mode": "closed"},
                    status_code=503,
                )
            broadcast("WARN", "presidio unreachable: forwarding unfiltered (fail-open)")
            clean_message = message

    # --- attachment ---
    warning_types: list[str] = []
    attachment_bytes = None
    attachment_filename = None
    attachment_content_type = None

    if attachment is not None:
        attachment_bytes = await attachment.read()
        attachment_filename = attachment.filename
        attachment_content_type = attachment.content_type

        if middleware == "off":
            broadcast("WARN", "no middleware: forwarding attachment unfiltered")
            entities = []
        else:
            try:
                entities = await analyze_image(attachment_filename, attachment_bytes, attachment_content_type)
            except httpx.HTTPError:
                if FAIL_MODE == "closed":
                    broadcast("ERROR", "image: presidio-image-redactor unreachable, FAIL_MODE=closed → blocking")
                    return JSONResponse(
                        {"error": "privacy middleware unavailable", "fail_mode": "closed"},
                        status_code=503,
                    )
                broadcast("WARN", "presidio unreachable: forwarding attachment unfiltered (fail-open)")
                entities = []

        if entities:
            warning_types = sorted({e["entity_type"] for e in entities})
            policy = _state["attachment_policy"]
            if policy == "block":
                broadcast(
                    "WARN",
                    f"image: {len(entities)} entities → {', '.join(warning_types)} — policy=block, rejecting submission",
                )
                return JSONResponse(
                    {"error": "attachment contains PII", "entities": warning_types},
                    status_code=422,
                )
            broadcast(
                "WARN",
                f"image: {len(entities)} entities → {', '.join(warning_types)} — policy=warn, forwarding with warning",
            )
        else:
            broadcast("INFO", "image: clean, 0 entities")

    # --- forward; X-PII-Warning reflects the attachment policy only ---
    warning_header = ",".join(warning_types) or None

    form = {"message": clean_message}
    if warning_header:
        form["pii_warning"] = warning_header
    files = None
    if attachment_bytes is not None:
        files = {
            "attachment": (
                attachment_filename,
                attachment_bytes,
                attachment_content_type or "application/octet-stream",
            )
        }

    resp = await _client.post(f"{BACKEND_URL}/submit", data=form, files=files)
    broadcast("INFO", f"forwarded to backend-api → {resp.status_code}")
    return JSONResponse(resp.json(), status_code=resp.status_code)
