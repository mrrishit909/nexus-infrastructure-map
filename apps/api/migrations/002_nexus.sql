-- NEXUS domain tables (blueprint 07 section 5). Asset and dependency ids are readable codes (NX-14, SUB-BUD-A) rather than UUIDs, so
-- scenarios and logs stay legible. tenant_id is NULL for the shared synthetic network and set for a tenant's private layer.
CREATE TABLE infrastructure_assets (
  id TEXT PRIMARY KEY,
  tenant_id UUID REFERENCES organizations(id),             -- (+) NULL = shared layer
  asset_type TEXT NOT NULL CHECK (asset_type IN ('submarine_cable','terrestrial_link','landing_station','data_center','substation','power_plant','pipeline','port')),
  name TEXT,
  owner_org TEXT,
  capacity NUMERIC,                                        -- Tbps each way for links
  status TEXT DEFAULT 'in_service',
  geom JSONB,                                              -- GeoJSON Point or LineString (PostGIS not used: see README)
  metadata JSONB,                                          -- region, metro, endpoints, latency, failure rate, repair and backup hours
  created_by TEXT, updated_at TIMESTAMPTZ DEFAULT now(), deleted_at TIMESTAMPTZ
);
CREATE INDEX infrastructure_assets_type ON infrastructure_assets (asset_type);

CREATE TABLE dependencies (
  id TEXT PRIMARY KEY,
  tenant_id UUID REFERENCES organizations(id),             -- (+)
  upstream_asset_id TEXT REFERENCES infrastructure_assets(id),
  downstream_asset_id TEXT REFERENCES infrastructure_assets(id),
  dependency_type TEXT CHECK (dependency_type IN ('power','fuel','telecom')),
  weight DOUBLE PRECISION,
  redundancy_group TEXT,
  metadata JSONB
);
CREATE INDEX dependencies_upstream ON dependencies (upstream_asset_id);
CREATE INDEX dependencies_downstream ON dependencies (downstream_asset_id);

CREATE TABLE demands (                                     -- (+) traffic matrix, shared
  id TEXT PRIMARY KEY, from_asset TEXT REFERENCES infrastructure_assets(id), to_asset TEXT REFERENCES infrastructure_assets(id), tbps DOUBLE PRECISION, label TEXT
);

CREATE TABLE scenarios (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES organizations(id),    -- (+)
  name TEXT,
  created_by TEXT,
  initial_failures JSONB,
  parameters JSONB,
  status TEXT DEFAULT 'created',                           -- (+)
  summary JSONB,                                           -- (+) last run
  created_at TIMESTAMPTZ DEFAULT now(), updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE simulation_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES organizations(id),    -- (+)
  scenario_id UUID REFERENCES scenarios(id),
  seq INT NOT NULL,                                        -- (+) order within a run, for pagination
  sim_time_seconds DOUBLE PRECISION,
  asset_id TEXT,
  event_type TEXT,
  severity DOUBLE PRECISION,
  cause_asset_id TEXT,
  details JSONB
);
CREATE INDEX simulation_events_scenario ON simulation_events (scenario_id, seq);

CREATE TABLE client_telemetry (id BIGSERIAL PRIMARY KEY, at TIMESTAMPTZ DEFAULT now(), sample JSONB NOT NULL);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexus_app') THEN CREATE ROLE nexus_app LOGIN PASSWORD 'app-dev-only'; END IF;
END $$;
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO nexus_app;
GRANT DELETE ON simulation_events TO nexus_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO nexus_app;
REVOKE UPDATE, DELETE ON audit_log FROM nexus_app;
-- NULLIF: a pooled connection may carry app.tenant = '' after a previous transaction; '' must mean "no tenant", not a cast error
DO $$ DECLARE t TEXT; BEGIN
  FOREACH t IN ARRAY ARRAY['scenarios','simulation_events','audit_log','idempotency_keys'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = NULLIF(current_setting(''app.tenant'', true), '''')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant'', true), '''')::uuid)', t);
  END LOOP;
  -- private layers: shared rows (tenant_id NULL) are visible to everyone, private rows only to their tenant; writes only to your own
  FOREACH t IN ARRAY ARRAY['infrastructure_assets','dependencies'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY layer_visibility ON %I FOR SELECT USING (tenant_id IS NULL OR tenant_id = NULLIF(current_setting(''app.tenant'', true), '''')::uuid)', t);
    EXECUTE format('CREATE POLICY layer_write ON %I FOR INSERT WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant'', true), '''')::uuid)', t);
    EXECUTE format('CREATE POLICY layer_update ON %I FOR UPDATE USING (tenant_id = NULLIF(current_setting(''app.tenant'', true), '''')::uuid)', t);
  END LOOP;
END $$;
