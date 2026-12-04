ALTER TABLE jobs ADD COLUMN shared_configs_json TEXT NOT NULL DEFAULT '[]'
    CHECK (json_valid(shared_configs_json) AND json_type(shared_configs_json) = 'array');
