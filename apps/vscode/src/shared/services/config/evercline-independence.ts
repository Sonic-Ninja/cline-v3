/**
 * EverCline independent-distribution service policy.
 *
 * EverCline is an independently maintained continuation of the Cline v3
 * harness. It has no Cline account backend: the upstream hosted services
 * (app.cline.bot / api.cline.bot accounts, credits, hosted inference,
 * enterprise remote configuration, MCP marketplace catalog, remote
 * banners) are not operated for this distribution.
 *
 * This module is the single policy source consulted by the paths that
 * would otherwise contact Cline-owned services in the background:
 *
 *  - Controller startup: Cline-account token restoration and the hourly
 *    enterprise remote-config fetch.
 *  - Task start / auth callback: fire-and-forget remote-config fetches.
 *  - The cross-window secret watcher that re-restores account tokens.
 *  - The MCP marketplace catalog fetch (manual MCP configuration remains
 *    fully supported and is unaffected).
 *
 * Direct, user-configured model providers (Anthropic, OpenAI, Gemini,
 * Bedrock, Ollama, OpenAI-compatible endpoints, ...) are NOT gated here:
 * traffic to a provider the user selected is expected and supported.
 *
 * The values are compile-time constants rather than user settings so a
 * remote response, environment variable, or version string can never
 * re-enable upstream service dependence (see EC-02.2/EC-02.3 in
 * docs/independence/). Re-enabling any of these requires a deliberate
 * code change plus a documented, SWD-owned replacement service.
 */
export const EVERCLINE_SERVICE_POLICY = {
	/**
	 * Cline-account features: login restoration, background token refresh,
	 * credits/billing, hosted inference onboarding. Disabled — EverCline has
	 * no account backend.
	 */
	clineAccountEnabled: false,
	/**
	 * Enterprise remote configuration (startup fetch + hourly refresh from
	 * the Cline API). Disabled — local settings are authoritative.
	 */
	remoteConfigEnabled: false,
	/**
	 * The hosted MCP marketplace catalog fetch. Disabled — manual MCP server
	 * configuration (stdio/HTTP/SSE) remains fully supported.
	 */
	mcpMarketplaceFetchEnabled: false,
} as const

/** Whether Cline-account restoration/refresh paths may run. */
export function isClineAccountEnabled(): boolean {
	return EVERCLINE_SERVICE_POLICY.clineAccountEnabled
}

/** Whether the enterprise remote-config fetch may run. */
export function isRemoteConfigFetchEnabled(): boolean {
	return EVERCLINE_SERVICE_POLICY.remoteConfigEnabled
}

/** Whether the hosted MCP marketplace catalog may be fetched. */
export function isMcpMarketplaceFetchEnabled(): boolean {
	return EVERCLINE_SERVICE_POLICY.mcpMarketplaceFetchEnabled
}
