-- Unified Telemetry Bus storage table (`telemetry_points`) + guarded backfill from `house_observations`.

CREATE TABLE telemetry_points (
    id TEXT PRIMARY KEY NOT NULL,
    ts TEXT NOT NULL,
    resource_id TEXT REFERENCES resources(id) ON DELETE SET NULL,
    asset_id TEXT REFERENCES house_assets(id) ON DELETE SET NULL,
    integration_instance_id TEXT REFERENCES integrations(id) ON DELETE SET NULL,
    provider_key TEXT NOT NULL,
    metric TEXT NOT NULL,
    value_num DOUBLE PRECISION,
    value_text TEXT,
    value_bool INTEGER,
    unit TEXT,
    tags_json TEXT NOT NULL DEFAULT '{}',
    resolution TEXT NOT NULL DEFAULT 'raw'
);

CREATE INDEX idx_telemetry_metric_ts ON telemetry_points(metric, ts DESC);
CREATE INDEX idx_telemetry_resource_metric_ts ON telemetry_points(resource_id, metric, ts DESC);
CREATE INDEX idx_telemetry_asset_metric_ts ON telemetry_points(asset_id, metric, ts DESC);
CREATE INDEX idx_telemetry_res_ts ON telemetry_points(resolution, ts DESC);

INSERT OR IGNORE INTO telemetry_points (
    id, ts, resource_id, asset_id, integration_instance_id,
    provider_key, metric, value_num, value_text, value_bool,
    unit, tags_json, resolution
)
SELECT
    ho.id,
    CASE
        WHEN ho.observed_at LIKE '%+00:00' THEN substr(ho.observed_at, 1, length(ho.observed_at) - 6) || 'Z'
        ELSE ho.observed_at
    END,
    r.id,
    ha.id,
    ii.id,
    COALESCE(
        NULLIF(ho.source, ''),
        ii.provider_key,
        'house_observation'
    ),
    CASE trim(ho.metric)
        WHEN 'current_temp_f' THEN 'temp_f'
        WHEN 'poe_watts' THEN 'power_w'
        WHEN 'power_watts' THEN 'power_w'
        WHEN 'power' THEN 'power_w'
        WHEN 'watts' THEN 'power_w'
        WHEN 'active_power_w' THEN 'power_w'
        WHEN 'active_power' THEN 'power_w'
        WHEN 'energy' THEN 'energy_kwh'
        WHEN 'kwh' THEN 'energy_kwh'
        WHEN 'total_energy' THEN 'energy_kwh'
        WHEN 'voltage' THEN 'voltage_v'
        WHEN 'current' THEN 'current_a'
        WHEN 'humidity' THEN 'humidity_pct'
        WHEN 'battery' THEN 'battery_pct'
        WHEN 'wan_latency_ms' THEN 'latency_ms'
        ELSE trim(ho.metric)
    END,
    CASE
        WHEN json_valid(ho.value_json) AND json_type(ho.value_json) IN ('integer', 'real') THEN CAST(ho.value_json AS REAL)
        ELSE NULL
    END,
    CASE
        WHEN json_valid(ho.value_json) AND json_type(ho.value_json) = 'text' THEN json_extract(ho.value_json, '$')
        WHEN json_valid(ho.value_json) AND json_type(ho.value_json) IN ('object', 'array') THEN ho.value_json
        WHEN NOT json_valid(ho.value_json) THEN ho.value_json
        ELSE NULL
    END,
    CASE
        WHEN json_valid(ho.value_json) AND json_type(ho.value_json) = 'true' THEN 1
        WHEN json_valid(ho.value_json) AND json_type(ho.value_json) = 'false' THEN 0
        ELSE NULL
    END,
    ho.unit,
    CASE
        WHEN json_valid(ho.metadata_json) AND NULLIF(trim(ho.metadata_json), '') IS NOT NULL THEN ho.metadata_json
        ELSE '{}'
    END,
    'raw'
FROM house_observations ho
LEFT JOIN house_assets ha ON ha.id = ho.asset_id
LEFT JOIN resources r ON r.id = COALESCE(
    CASE WHEN json_valid(ho.metadata_json) THEN json_extract(ho.metadata_json, '$.resource_id') ELSE NULL END,
    ha.linked_resource_id
)
LEFT JOIN integrations ii ON ii.id = r.integration_instance_id;
