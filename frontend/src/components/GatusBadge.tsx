import { GATUS_URL } from "../config";

// Gatus badge key = "{group}_{name}" with separators hyphenated; our
// endpoints are all in the "demo" group (see gatus/config.yml).
export default function GatusBadge({ endpoint, refreshKey }: { endpoint: string; refreshKey: number }) {
  const key = `demo_${endpoint}`;
  // Badge SVGs are static per URL, so bust the cache on each refresh tick to
  // actually see state changes (e.g. Presidio flipping DOWN within ~10s).
  const src = `${GATUS_URL}/api/v1/endpoints/${key}/health/badge.svg?t=${refreshKey}`;
  return <img className="gatus-badge" src={src} alt={`${endpoint} health`} />;
}
