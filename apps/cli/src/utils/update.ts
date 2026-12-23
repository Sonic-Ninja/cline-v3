import { printInfo } from "./display"

/**
 * EverCline maintained-distribution update policy.
 *
 * EverCline is an independently maintained continuation of the Cline v3
 * harness. The upstream `cline` npm package has moved to a different runtime
 * and MUST NEVER replace this build, regardless of what version string this
 * build carries. Earlier revisions suppressed upstream self-update only when
 * the version contained the substring "-legacy."; that was fragile because an
 * ordinary EverCline release version (for example "1.0.0" or "3.89.3") would
 * silently re-enable installation of the upstream package, the Kanban UI, and
 * the replacement SDK.
 *
 * This module is the single policy source. The rules are explicit and do not
 * depend on version spelling:
 *
 *  1. Automatic installation updates are DISABLED. Startup never contacts a
 *     package registry and never spawns an installer.
 *  2. The manual update command never installs anything. It prints verified
 *     EverCline instructions pointing at the maintained repository.
 *  3. Nothing in this module may install or launch the upstream `cline`
 *     package, the `kanban` package, or `@cline/sdk` — not as a primary path
 *     and not as a fallback.
 *
 * Changing this policy (for example to add a notification-only version check
 * against the maintained repository) requires a deliberate review; see
 * docs/independence/identity-and-compatibility.md.
 */
export const EVERCLINE_UPDATE_POLICY = {
	/** Automatic self-update on startup. Must stay false for EverCline. */
	autoUpdateEnabled: false,
	/** Whether the manual update command may install packages. Must stay false. */
	manualInstallEnabled: false,
	/** Where users obtain reviewed EverCline updates. */
	repositoryUrl: "https://github.com/Sonic-Web-Dev/evercline",
	/** Human-readable release guidance shown by the update command. */
	releasesUrl: "https://github.com/Sonic-Web-Dev/evercline/releases",
} as const

interface CheckForUpdatesOptions {
	verbose?: boolean
	/** Retained for call-site compatibility; Kanban is never installed or updated. */
	includeKanban?: boolean
}

/**
 * Startup auto-update hook.
 *
 * Intentionally a no-op for every version string: EverCline never performs
 * automatic installation updates, never queries the upstream npm registry,
 * and never spawns a package manager. This holds for legacy-suffixed
 * versions, stable versions, and prereleases alike.
 */
export function autoUpdateOnStartup(_currentVersion: string): void {
	// EVERCLINE_UPDATE_POLICY.autoUpdateEnabled is false by policy.
	// No registry fetch. No installer spawn. No Kanban. No fallback.
	return
}

/**
 * Manual update command (`evercline update` / `--update`).
 *
 * Gives verified EverCline instructions instead of installing packages.
 * Never contacts the upstream registry, never installs `cline`, `kanban`,
 * or `@cline/sdk`, and never executes a downloaded script — for every
 * version string.
 */
export async function checkForUpdates(currentVersion: string, options: CheckForUpdatesOptions = {}): Promise<void> {
	printInfo(`EverCline ${currentVersion} uses a maintained-distribution update policy.`)
	printInfo("Automatic package updates are disabled for this independently maintained build.")
	printInfo(`Review and install updates from ${EVERCLINE_UPDATE_POLICY.repositoryUrl}`)
	printInfo(`Release notes and artifacts: ${EVERCLINE_UPDATE_POLICY.releasesUrl}`)
	if (options.verbose) {
		printInfo(`Current version: ${currentVersion}`)
		printInfo("Policy: autoUpdateEnabled=false, manualInstallEnabled=false")
	}
}
