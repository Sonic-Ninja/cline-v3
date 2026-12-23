import { expect } from "chai"
import { describe, it } from "mocha"
import {
	EVERCLINE_SERVICE_POLICY,
	isClineAccountEnabled,
	isMcpMarketplaceFetchEnabled,
	isRemoteConfigFetchEnabled,
} from "../evercline-independence"
import { isPostHogConfigValid, posthogConfig } from "../posthog-config"

/**
 * EverCline independent-distribution policy invariants (AT-12/AT-14/AT-33).
 *
 * These assertions are the executable form of the service-independence
 * contract: no Cline-account restoration, no enterprise remote-config fetch,
 * no hosted MCP marketplace fetch, and no upstream analytics configuration
 * may ship in this distribution. If a future change flips any of these, this
 * test fails and the change must come with a documented, SWD-owned
 * replacement service (see docs/independence/service-inventory.md).
 */
describe("EverCline independence service policy", () => {
	it("disables Cline-account restoration and background refresh", () => {
		expect(EVERCLINE_SERVICE_POLICY.clineAccountEnabled).to.equal(false)
		expect(isClineAccountEnabled()).to.equal(false)
	})

	it("disables the enterprise remote-config fetch (startup, hourly, per-task)", () => {
		expect(EVERCLINE_SERVICE_POLICY.remoteConfigEnabled).to.equal(false)
		expect(isRemoteConfigFetchEnabled()).to.equal(false)
	})

	it("disables the hosted MCP marketplace catalog fetch", () => {
		expect(EVERCLINE_SERVICE_POLICY.mcpMarketplaceFetchEnabled).to.equal(false)
		expect(isMcpMarketplaceFetchEnabled()).to.equal(false)
	})

	it("ships no analytics API keys and no upstream analytics destination", () => {
		expect(posthogConfig.apiKey).to.equal(undefined)
		expect(posthogConfig.errorTrackingApiKey).to.equal(undefined)
		expect(posthogConfig.host).to.equal("")
		expect(posthogConfig.host).to.not.include("cline.bot")
		expect(isPostHogConfigValid(posthogConfig)).to.equal(false)
	})
})
