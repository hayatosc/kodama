-- Optional native web_search model for a provider. No row means the agent's own model.
CREATE TABLE provider_search_models (
  provider TEXT PRIMARY KEY NOT NULL,
  search_model TEXT NOT NULL
);
