INSERT INTO provider_search_models (provider, search_model)
VALUES (:provider, :searchModel)
ON CONFLICT (provider) DO UPDATE SET search_model = excluded.search_model;
