import { GATEWAY_URL } from "./config";

export interface Submission {
  id: number;
  message: string;
  pii_warning: string | null;
  has_attachment: boolean;
  reply: string;
  received_at: number;
}

export interface SubmitResult {
  ok: boolean;
  status: number;
  body: any;
}

export async function submit(message: string, attachment: File | null): Promise<SubmitResult> {
  const form = new FormData();
  form.set("message", message);
  if (attachment) form.set("attachment", attachment);

  const resp = await fetch(`${GATEWAY_URL}/submit`, { method: "POST", body: form });
  const body = await resp.json().catch(() => ({}));
  return { ok: resp.ok, status: resp.status, body };
}

export async function setAttachmentPolicy(policy: "warn" | "block"): Promise<void> {
  await fetch(`${GATEWAY_URL}/policy`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ policy }),
  });
}

export async function setMiddleware(middleware: "on" | "off"): Promise<void> {
  await fetch(`${GATEWAY_URL}/middleware`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ middleware }),
  });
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
