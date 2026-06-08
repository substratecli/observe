/* ============================================================
   Substrate Observe — Connection settings tab.
   Prometheus URL, LiteLLM endpoint, retention hours, retry count.
   ============================================================ */
import { Field, inputStyle, selStyle } from './shared';

// ---- Tab-specific config keys --------------------------------------------

export interface ConnectionValues {
  prometheus_url: string;
  litellm_endpoint: string;
  retention_hours: string;
  retry_count: string;
}

const DEFAULTS: ConnectionValues = {
  prometheus_url: 'http://localhost:9090',
  litellm_endpoint: '',
  retention_hours: '72',
  retry_count: '1',
};

// ---- Shared form styles (from shared module) ------------------------------


export default function ConnectionTab({
  values = DEFAULTS,
  onChange,
}: {
  values?: Partial<ConnectionValues>;
  onChange?: (key: string, value: string) => void;
}) {
  const v: ConnectionValues = { ...DEFAULTS, ...values };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <Field
        label="Prometheus URL"
        helpText="URL of the Prometheus instance scraping LiteLLM proxy metrics."
      >
        <input
          type="text"
          value={v.prometheus_url}
          onChange={(e) => onChange?.('connection.prometheus_url', e.target.value)}
          placeholder="http://localhost:9090"
          style={inputStyle}
        />
      </Field>

      <Field
        label="LiteLLM Proxy Endpoint"
        helpText="Base URL of the LiteLLM proxy (used for model discovery and onboarding)."
      >
        <input
          type="text"
          value={v.litellm_endpoint}
          onChange={(e) => onChange?.('connection.litellm_endpoint', e.target.value)}
          placeholder="http://localhost:4000"
          style={inputStyle}
        />
      </Field>

      <Field label="Data Retention (hours)" helpText="Number of hours of metric data to retain in Prometheus.">
        <select
          value={v.retention_hours}
          onChange={(e) => onChange?.('connection.retention_hours', e.target.value)}
          style={selStyle}
        >
          {['24', '48', '72', '168', '720'].map((o) => (
            <option key={o} value={o}>{o}</option>
          ))}
        </select>
      </Field>

      <Field label="Retry Count" helpText="Number of retry attempts before giving up on failed requests.">
        <input
          type="text"
          inputMode="numeric"
          value={v.retry_count}
          onChange={(e) => onChange?.('connection.retry_count', e.target.value)}
          placeholder="1"
          style={inputStyle}
        />
      </Field>
    </div>
  );
}
