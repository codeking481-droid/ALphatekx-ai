-- Biz runs on Biz server credits only. Remove saved bring-your-own
-- AI provider keys and per-user Tavily keys; server environment keys,
-- MCP server credentials, Gmail, and coder credentials are untouched.
DELETE FROM integration_accounts
WHERE provider_id LIKE 'byok:%'
   OR provider_id = 'tavily_search';
