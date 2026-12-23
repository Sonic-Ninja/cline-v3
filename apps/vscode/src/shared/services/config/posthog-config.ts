export interface PostHogClientConfig {
	/**
	 * The main API key for PostHog telemetry service.
	 */
	apiKey?: string | undefined
	/**
	 * The API key for PostHog used only for error tracking service.
	 */
	errorTrackingApiKey?: string | undefined
	enableErrorAutocapture?: boolean
	host: string
	uiHost: string
}

/**
 * Helper type for a valid PostHog client configuration.
 * Must contains api keys for both telemetry and error tracking.
 */
export interface PostHogClientValidConfig extends PostHogClientConfig {
	apiKey: string
	errorTrackingApiKey: string
}

/**
 * EverCline independent-distribution telemetry policy.
 *
 * Upstream builds injected PostHog API keys at build time and sent telemetry,
 * error reports, and remote feature-flag lookups to the upstream analytics
 * host (data.cline.bot). EverCline is independently maintained: it ships no
 * analytics API keys and no upstream analytics destination. With no API keys,
 * `isPostHogConfigValid` is always false, so the telemetry, error-reporting,
 * and feature-flag factories all construct their no-op providers, and feature
 * flags resolve from the local `FeatureFlagDefaultValue` table.
 *
 * Telemetry is OFF by default. Remote analytics may only be reintroduced as a
 * deliberate, documented decision with an SWD-owned destination — never by a
 * build-time environment variable. See docs/independence/service-inventory.md.
 */
export const posthogConfig: PostHogClientConfig = {
	apiKey: undefined,
	errorTrackingApiKey: undefined,
	host: "",
	uiHost: "",
	enableErrorAutocapture: false,
}

export function isPostHogConfigValid(config: PostHogClientConfig): config is PostHogClientValidConfig {
	// EverCline ships no analytics keys, so this is false for shipped builds.
	// The shape check is retained so unit tests can stub validity explicitly.
	return (
		typeof config.apiKey === "string" &&
		config.apiKey.length > 0 &&
		typeof config.errorTrackingApiKey === "string" &&
		config.errorTrackingApiKey.length > 0 &&
		typeof config.host === "string" &&
		config.host.length > 0 &&
		typeof config.uiHost === "string"
	)
}
