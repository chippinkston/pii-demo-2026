import { BACKEND_URL, DEMO_CONTROL_URL, GATEWAY_URL } from "./config";

export interface Submission {
  id: number;
  name: string;
  message: string;
  pii_warning: string | null;
  has_attachment: boolean;
  received_at: number;
}

export interface SubmitResult {
  ok: boolean;
  status: number;
  body: any;
}

export async function submit(
  name: string,
  message: string,
  attachment: File | null,
): Promise<SubmitResult> {
  const form = new FormData();
  form.set("name", name);
  form.set("message", message);
  if (attachment) form.set("attachment", attachment);

  const resp = await fetch(`${GATEWAY_URL}/submit`, { method: "POST", body: form });
  const body = await resp.json().catch(() => ({}));
  return { ok: resp.ok, status: resp.status, body };
}

export async function fetchSubmissions(): Promise<Submission[]> {
  const resp = await fetch(`${BACKEND_URL}/submissions`);
  if (!resp.ok) return [];
  return resp.json();
}

export async function setAttachmentPolicy(policy: "warn" | "block"): Promise<void> {
  await fetch(`${GATEWAY_URL}/policy`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ policy }),
  });
}

export async function getAttachmentPolicy(): Promise<"warn" | "block"> {
  const resp = await fetch(`${GATEWAY_URL}/policy`);
  const body = await resp.json();
  return body.policy;
}

export async function startPresidio(): Promise<void> {
  await fetch(`${DEMO_CONTROL_URL}/presidio/start`, { method: "POST" });
}

export async function stopPresidio(): Promise<void> {
  await fetch(`${DEMO_CONTROL_URL}/presidio/stop`, { method: "POST" });
}

export function openLogStream(onLine: (line: string) => void): EventSource {
  const source = new EventSource(`${GATEWAY_URL}/logs/stream`);
  source.onmessage = (ev) => {
    try {
      onLine(JSON.parse(ev.data));
    } catch {
      onLine(ev.data);
    }
  };
  return source;
}
