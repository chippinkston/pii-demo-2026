"""Deliberately unfiltered demo backend. Stores exactly what it is sent.

This service has no PII awareness at all - it represents "the backend that
gets whatever made it through the layers upstream". Anything you see stored
here is a measure of what those layers missed or let through.

It also sends a reply, the way a real chat/ticketing backend would - and it
can only echo back whatever it was given. When Rampart redacted the message,
that's still-placeholdered text (`[GIVEN_NAME_1]`, `[SSN_1]`); when Presidio
anonymized something, that's an `<ENTITY_TYPE>` token. This backend has no
way to tell those apart from a backend's-eye view - it just reflects what it
received. The frontend is what turns Rampart's placeholders back into real
values for display (see rampart.ts `revealText`); the `<ENTITY_TYPE>` tokens
stay opaque forever, because Presidio's anonymization is one-way.
"""
import logging
import time
from itertools import count
from typing import Optional

from fastapi import FastAPI, File, Form, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("backend-api")

app = FastAPI(title="backend-api")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

_ids = count(1)
SUBMISSIONS: list[dict] = []
ATTACHMENTS: dict[int, dict] = {}


@app.get("/health")
def health():
    return {"status": "ok"}


@app.post("/submit")
async def submit(
    name: str = Form(...),
    message: str = Form(...),
    pii_warning: Optional[str] = Form(None),
    attachment: Optional[UploadFile] = File(None),
):
    sub_id = next(_ids)
    reply = f'Thanks, {name}! We\'ve logged your message: "{message}"'
    if attachment is not None:
        reply += " along with your attachment"
    if pii_warning:
        reply += f". (flagged on the way in: {pii_warning})"
    else:
        reply += "."

    record = {
        "id": sub_id,
        "name": name,
        "message": message,
        "pii_warning": pii_warning or None,
        "has_attachment": attachment is not None,
        "reply": reply,
        "received_at": time.time(),
    }
    if attachment is not None:
        content = await attachment.read()
        ATTACHMENTS[sub_id] = {
            "filename": attachment.filename,
            "content_type": attachment.content_type or "application/octet-stream",
            "data": content,
        }
    SUBMISSIONS.append(record)
    warn_suffix = f" · warning: {pii_warning}" if pii_warning else ""
    log.info("POST /submit 200 · stored #%d%s", sub_id, warn_suffix)
    # Return the full record, not just {id, status}: the frontend renders
    # its Backend panel straight off this one response instead of polling
    # GET /submissions, so the network tab shows exactly one request per
    # demo action instead of a recurring background poll.
    return JSONResponse({**record, "status": "stored"})


@app.get("/submissions")
def list_submissions():
    """Used only by scripts/reset.sh and for manual inspection - the
    frontend does not poll this during normal use (see /submit above)."""
    return list(reversed(SUBMISSIONS))


@app.get("/attachments/{sub_id}")
def get_attachment(sub_id: int):
    att = ATTACHMENTS.get(sub_id)
    if not att:
        return JSONResponse({"error": "not found"}, status_code=404)
    return Response(content=att["data"], media_type=att["content_type"])


@app.delete("/submissions")
def reset():
    SUBMISSIONS.clear()
    ATTACHMENTS.clear()
    log.info("DELETE /submissions · inbox cleared")
    return {"status": "cleared"}
