DELETE FROM mcp_oauth_clients
WHERE registration_id = :registrationId AND status = 'registering';
