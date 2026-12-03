-- Daily pre-aggregated household telemetry rollups for instant Stats & Annual Wrapped queries.

CREATE TABLE stats_daily_rollups (
    day TEXT PRIMARY KEY NOT NULL,
    total_events INTEGER NOT NULL DEFAULT 0,
    total_commands INTEGER NOT NULL DEFAULT 0,
    automation_runs INTEGER NOT NULL DEFAULT 0,
    motion_events INTEGER NOT NULL DEFAULT 0,
    smart_detections INTEGER NOT NULL DEFAULT 0,
    person_detections INTEGER NOT NULL DEFAULT 0,
    vehicle_detections INTEGER NOT NULL DEFAULT 0,
    package_detections INTEGER NOT NULL DEFAULT 0,
    animal_detections INTEGER NOT NULL DEFAULT 0,
    doorbell_rings INTEGER NOT NULL DEFAULT 0,
    light_events INTEGER NOT NULL DEFAULT 0,
    light_commands INTEGER NOT NULL DEFAULT 0,
    climate_events INTEGER NOT NULL DEFAULT 0,
    network_events INTEGER NOT NULL DEFAULT 0,
    avg_temp_f REAL,
    min_temp_f REAL,
    max_temp_f REAL,
    avg_humidity_pct REAL,
    avg_poe_watts REAL,
    peak_poe_watts REAL,
    peak_clients INTEGER NOT NULL DEFAULT 0,
    hourly_activity_json TEXT NOT NULL DEFAULT '[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]',
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_domain_events_ts_type ON domain_events(timestamp, event_type);
CREATE INDEX IF NOT EXISTS idx_house_observations_metric_ts ON house_observations(metric, observed_at);
CREATE INDEX IF NOT EXISTS idx_command_executions_created_at ON command_executions(created_at);
