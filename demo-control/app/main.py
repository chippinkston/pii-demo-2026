"""demo-control: starts/stops the Presidio containers from the browser so
the demo page can toggle "middleware present vs. absent" with one click.

This is a DEMO SHORTCUT ONLY. It mounts the host Docker socket read-write
access via the docker SDK, which is equivalent to root on the host. Never do
this in a real deployment - it is bound to 127.0.0.1 in docker-compose.yml
for exactly that reason, and nothing else about this stack should be taken
as a production pattern.
"""
import os

import docker
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

CONTAINER_NAMES = [
    n.strip()
    for n in os.environ.get(
        "PRESIDIO_CONTAINERS",
        "pii-demo-presidio-analyzer,pii-demo-presidio-anonymizer,pii-demo-presidio-image-redactor",
    ).split(",")
    if n.strip()
]

app = FastAPI(title="demo-control")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

_docker = docker.from_env()


@app.get("/health")
def health():
    return {"status": "ok"}


def _apply(action: str) -> dict:
    results = {}
    for name in CONTAINER_NAMES:
        try:
            container = _docker.containers.get(name)
            if action == "start":
                container.start()
            else:
                container.stop(timeout=5)
            results[name] = "ok"
        except docker.errors.NotFound:
            results[name] = "not found"
        except Exception as exc:  # noqa: BLE001 - surface to caller for the demo
            results[name] = f"error: {exc}"
    return results


@app.post("/presidio/start")
def start_presidio():
    return {"action": "start", "containers": _apply("start")}


@app.post("/presidio/stop")
def stop_presidio():
    return {"action": "stop", "containers": _apply("stop")}


@app.get("/presidio/status")
def presidio_status():
    statuses = {}
    for name in CONTAINER_NAMES:
        try:
            statuses[name] = _docker.containers.get(name).status
        except docker.errors.NotFound:
            statuses[name] = "not found"
    return statuses
