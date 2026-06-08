/* ============================================================
   Substrate Observe — connection / dependency health.
   Mirrors backend/api/connections.go. Drives the onboarding flow and lets
   real-data widgets tell "Prometheus is down" apart from "no LiteLLM
   traffic yet" — the two cases need very different UI.
   ============================================================ */

export interface Connections {
  prometheus: { reachable: boolean; error?: string };
  litellm: { metricsPresent: boolean; metricCount: number };
  database: { enabled: boolean };
  checkedAt: number;
}

/** Coarse health state derived from a Connections snapshot. */
export type ConnHealth = 'ok' | 'no-litellm' | 'prometheus-down';

export function connHealth(c: Connections | undefined): ConnHealth {
  if (!c || !c.prometheus.reachable) return 'prometheus-down';
  if (!c.litellm.metricsPresent) return 'no-litellm';
  return 'ok';
}
