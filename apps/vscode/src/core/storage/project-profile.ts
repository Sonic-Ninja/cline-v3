import { ApiHandlerSettingsKeys, type ApiHandlerOptionSettings, isSecretKey } from "@shared/storage/state-keys"
import fs from "fs/promises"
import path from "path"
import { Logger } from "@/shared/services/Logger"

/**
 * Project profile — per-project configuration loaded from
 * `<workspace>/.evercline/project.json`.
 *
 * The profile lets a project (committed to git) pin:
 *  - which model/provider configuration to use (overriding global settings),
 *  - which GLOBAL skills and rules apply to the project (whitelist),
 *  - a project identifier + free-form metadata that is attached to
 *    AWS Bedrock requests (requestMetadata) for per-project usage tracking
 *    in Bedrock model invocation logs.
 *
 * Secrets are never allowed in the profile — credentials stay in the
 * user's local secrets store.
 */
export interface ProjectProfile {
	/** Stable identifier for the project (e.g. "sonic-optic"). Attached to Bedrock requestMetadata. */
	projectId?: string
	/** Free-form string metadata merged into Bedrock requestMetadata (e.g. version, team). */
	meta?: Record<string, string>
	/** Model/API setting overrides. Keys must be valid ApiHandlerOptionSettings keys. */
	model?: Partial<ApiHandlerOptionSettings>
	/**
	 * Whitelist of GLOBAL skill names to make available in this project.
	 * When present, only the listed global skills load; project-local skills are unaffected.
	 * When absent, all global skills follow the user's global toggles.
	 */
	skills?: string[]
	/**
	 * Whitelist of GLOBAL rule file names (e.g. "network.md" or "network") to apply in this project.
	 * When present, only the listed global rules load; project-local .clinerules are unaffected.
	 * When absent, all global rules follow the user's global toggles.
	 */
	rules?: string[]
}

export const PROJECT_PROFILE_DIR = ".evercline"
export const PROJECT_PROFILE_FILENAME = "project.json"

/** Bedrock Converse requestMetadata constraints (see AWS docs). */
const REQUEST_METADATA_MAX_PAIRS = 16
const REQUEST_METADATA_KEY_MAX = 256
const REQUEST_METADATA_VALUE_MAX = 256
// Allowed characters per Bedrock requestMetadata spec
const REQUEST_METADATA_ALLOWED = /[^a-zA-Z0-9\s:_@$#=/+,\-.]/g

const VALID_MODEL_KEYS = new Set<string>(ApiHandlerSettingsKeys)

/**
 * Runtime type expectations for model setting values.
 * ApiHandlerOptionSettings is a compile-time type only (defaults are mostly
 * `undefined`), so values arriving from project.json must be checked here.
 * Keys not classified below are expected to be strings (the vast majority).
 * A mismatched value is dropped so the existing (global) setting stays effective.
 */
const NUMBER_MODEL_KEYS = new Set<string>([
	"fireworksModelMaxCompletionTokens",
	"fireworksModelMaxTokens",
	"requestTimeoutMs",
	"planModeThinkingBudgetTokens",
	"actModeThinkingBudgetTokens",
])
const BOOLEAN_MODEL_KEYS = new Set<string>([
	"liteLlmUsePromptCache",
	"awsUseCrossRegionInference",
	"awsUseGlobalInference",
	"awsBedrockUsePromptCache",
	"awsUseProfile",
	"azureIdentity",
	"sapAiCoreUseOrchestrationMode",
	"enableParallelToolCalling",
	"planModeAwsBedrockCustomSelected",
	"actModeAwsBedrockCustomSelected",
])

/** Keys whose values are plain objects (ModelInfo, header maps, model selectors). */
function isObjectModelKey(key: string): boolean {
	return key === "openAiHeaders" || key.endsWith("ModelInfo") || key.endsWith("VsCodeLmModelSelector")
}

/** Check a model setting value against the runtime type expected for its key. */
function isValidModelValue(key: string, value: unknown): boolean {
	if (NUMBER_MODEL_KEYS.has(key)) {
		return typeof value === "number" && Number.isFinite(value)
	}
	if (BOOLEAN_MODEL_KEYS.has(key)) {
		return typeof value === "boolean"
	}
	if (isObjectModelKey(key)) {
		return typeof value === "object" && value !== null && !Array.isArray(value)
	}
	return typeof value === "string"
}

/** Absolute path of the project profile file for a workspace. */
export function getProjectProfilePath(workspacePath: string): string {
	return path.join(workspacePath, PROJECT_PROFILE_DIR, PROJECT_PROFILE_FILENAME)
}

/**
 * Validate and normalize a parsed project.json object.
 * Invalid fields are dropped with a warning rather than failing the whole profile.
 */
export function validateProjectProfile(raw: unknown, source: string): ProjectProfile | undefined {
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
		Logger.warn(`[ProjectProfile] ${source}: root must be a JSON object; ignoring profile`)
		return undefined
	}
	const obj = raw as Record<string, unknown>
	const profile: ProjectProfile = {}

	if (obj.projectId !== undefined) {
		if (typeof obj.projectId === "string" && obj.projectId.trim()) {
			profile.projectId = obj.projectId.trim()
		} else {
			Logger.warn(`[ProjectProfile] ${source}: "projectId" must be a non-empty string; ignoring`)
		}
	}

	if (obj.meta !== undefined) {
		if (obj.meta !== null && typeof obj.meta === "object" && !Array.isArray(obj.meta)) {
			const meta: Record<string, string> = {}
			for (const [key, value] of Object.entries(obj.meta as Record<string, unknown>)) {
				if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
					meta[key] = String(value)
				} else {
					Logger.warn(`[ProjectProfile] ${source}: meta.${key} must be a string/number/boolean; ignoring`)
				}
			}
			profile.meta = meta
		} else {
			Logger.warn(`[ProjectProfile] ${source}: "meta" must be an object; ignoring`)
		}
	}

	if (obj.model !== undefined) {
		if (obj.model !== null && typeof obj.model === "object" && !Array.isArray(obj.model)) {
			const model: Record<string, unknown> = {}
			for (const [key, value] of Object.entries(obj.model as Record<string, unknown>)) {
				if (isSecretKey(key)) {
					Logger.warn(`[ProjectProfile] ${source}: model.${key} is a secret and is not allowed in project.json; ignoring`)
					continue
				}
				if (!VALID_MODEL_KEYS.has(key)) {
					Logger.warn(`[ProjectProfile] ${source}: model.${key} is not a recognized model setting; ignoring`)
					continue
				}
				if (value === undefined || value === null) {
					continue
				}
				if (!isValidModelValue(key, value)) {
					Logger.warn(
						`[ProjectProfile] ${source}: model.${key} has an invalid value type (${Array.isArray(value) ? "array" : typeof value}); ignoring`,
					)
					continue
				}
				model[key] = value
			}
			profile.model = model as Partial<ApiHandlerOptionSettings>
		} else {
			Logger.warn(`[ProjectProfile] ${source}: "model" must be an object; ignoring`)
		}
	}

	for (const listKey of ["skills", "rules"] as const) {
		const value = obj[listKey]
		if (value === undefined) {
			continue
		}
		if (Array.isArray(value) && value.every((v) => typeof v === "string")) {
			profile[listKey] = (value as string[]).map((v) => v.trim()).filter((v) => v.length > 0)
		} else {
			Logger.warn(`[ProjectProfile] ${source}: "${listKey}" must be an array of strings; ignoring`)
		}
	}

	return profile
}

/**
 * Load the project profile from `<workspacePath>/.evercline/project.json`.
 * Returns undefined when the file does not exist or is unreadable/invalid.
 * Never throws — a broken profile must not break startup.
 */
export async function loadProjectProfile(workspacePath: string | undefined): Promise<ProjectProfile | undefined> {
	if (!workspacePath) {
		return undefined
	}
	const profilePath = getProjectProfilePath(workspacePath)
	let contents: string
	try {
		contents = await fs.readFile(profilePath, "utf8")
	} catch {
		// File doesn't exist — the common case; no profile for this project.
		return undefined
	}
	try {
		const raw = JSON.parse(contents)
		const profile = validateProjectProfile(raw, profilePath)
		if (profile) {
			Logger.log(
				`[ProjectProfile] Loaded ${profilePath}` + (profile.projectId ? ` (projectId: ${profile.projectId})` : ""),
			)
		}
		return profile
	} catch (error) {
		Logger.error(`[ProjectProfile] Failed to parse ${profilePath}; ignoring profile`, error)
		return undefined
	}
}

/**
 * Sanitize a key/value map into a Bedrock Converse `requestMetadata`-safe object:
 * allowed characters only, length-capped keys/values, at most 16 pairs.
 */
export function sanitizeRequestMetadata(entries: Record<string, string>): Record<string, string> {
	const result: Record<string, string> = {}
	for (const [rawKey, rawValue] of Object.entries(entries)) {
		if (Object.keys(result).length >= REQUEST_METADATA_MAX_PAIRS) {
			Logger.warn(`[ProjectProfile] requestMetadata limited to ${REQUEST_METADATA_MAX_PAIRS} pairs; dropping extras`)
			break
		}
		const key = rawKey.replace(REQUEST_METADATA_ALLOWED, "_").slice(0, REQUEST_METADATA_KEY_MAX)
		const value = String(rawValue).replace(REQUEST_METADATA_ALLOWED, "_").slice(0, REQUEST_METADATA_VALUE_MAX)
		if (key.length === 0) {
			continue
		}
		result[key] = value
	}
	return result
}

/**
 * Build the Bedrock requestMetadata payload for a project profile.
 * Returns undefined when there is nothing to attach.
 */
export function buildProjectRequestMetadata(
	projectId: string | undefined,
	meta: Record<string, string> | undefined,
): Record<string, string> | undefined {
	const entries: Record<string, string> = {}
	if (projectId) {
		entries.projectId = projectId
	}
	for (const [key, value] of Object.entries(meta ?? {})) {
		// projectId wins over a meta key of the same name
		if (key !== "projectId" || !projectId) {
			entries[key] = value
		}
	}
	if (Object.keys(entries).length === 0) {
		return undefined
	}
	return sanitizeRequestMetadata(entries)
}
