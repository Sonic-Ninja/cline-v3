import * as fs from "fs/promises"
import * as os from "os"
import * as path from "path"
import should from "should"
import {
	buildProjectRequestMetadata,
	getGitHeadPath,
	getProjectProfilePath,
	loadProjectProfile,
	PROJECT_PROFILE_DIR,
	PROJECT_PROFILE_FILENAME,
	resolveProfileTokens,
	sanitizeRequestMetadata,
	validateProjectProfile,
} from "../project-profile"

/**
 * Write a minimal fake .git directory for token-resolution tests.
 * When `branch` is set, HEAD points at refs/heads/<branch>; otherwise HEAD
 * contains `detachedHash` (detached HEAD).
 */
async function writeGitDir(
	workspacePath: string,
	branch: string | undefined,
	originUrl: string,
	detachedHash?: string,
): Promise<void> {
	const gitDir = path.join(workspacePath, ".git")
	await fs.mkdir(gitDir, { recursive: true })
	const head = branch ? `ref: refs/heads/${branch}\n` : `${detachedHash}\n`
	await fs.writeFile(path.join(gitDir, "HEAD"), head, "utf8")
	await fs.writeFile(path.join(gitDir, "config"), `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${originUrl}\n`, "utf8")
}

describe("project-profile", () => {
	describe("validateProjectProfile", () => {
		it("should reject non-object roots", () => {
			should(validateProjectProfile(null, "test")).be.undefined()
			should(validateProjectProfile([], "test")).be.undefined()
			should(validateProjectProfile("string", "test")).be.undefined()
		})

		it("should accept a full valid profile", () => {
			const profile = validateProjectProfile(
				{
					projectId: "sonic-optic",
					meta: { version: "1.2.3", team: "platform" },
					model: {
						planModeApiProvider: "bedrock",
						planModeApiModelId: "anthropic.claude-sonnet-4-5-20250929-v1:0",
						awsRegion: "us-east-1",
					},
					skills: ["adr-process", "code-review"],
					rules: ["network", "storage.md"],
				},
				"test",
			)

			should(profile).not.be.undefined()
			profile!.projectId!.should.equal("sonic-optic")
			profile!.meta!.version.should.equal("1.2.3")
			profile!.model!.planModeApiProvider!.should.equal("bedrock")
			profile!.model!.awsRegion!.should.equal("us-east-1")
			profile!.skills!.should.deepEqual(["adr-process", "code-review"])
			profile!.rules!.should.deepEqual(["network", "storage.md"])
		})

		it("should drop unknown model keys", () => {
			const profile = validateProjectProfile({ model: { notARealKey: "x", awsRegion: "us-east-1" } }, "test")
			should(profile).not.be.undefined()
			should((profile!.model as any).notARealKey).be.undefined()
			profile!.model!.awsRegion!.should.equal("us-east-1")
		})

		it("should drop model values whose type does not match the setting", () => {
			const profile = validateProjectProfile(
				{
					model: {
						awsRegion: 42, // must be string
						awsUseCrossRegionInference: "yes", // must be boolean
						requestTimeoutMs: "5000", // must be number
						planModeApiModelId: ["not", "a", "string"], // must be string
						actModeApiProvider: "bedrock", // valid string
					},
				},
				"test",
			)
			should(profile).not.be.undefined()
			should(profile!.model!.awsRegion).be.undefined()
			should(profile!.model!.awsUseCrossRegionInference).be.undefined()
			should(profile!.model!.requestTimeoutMs).be.undefined()
			should(profile!.model!.planModeApiModelId).be.undefined()
			profile!.model!.actModeApiProvider!.should.equal("bedrock")
		})

		it("should accept correctly typed boolean/number/object model values", () => {
			const profile = validateProjectProfile(
				{
					model: {
						awsUseCrossRegionInference: true,
						requestTimeoutMs: 5000,
						openAiHeaders: { "x-team": "core" },
					},
				},
				"test",
			)
			should(profile).not.be.undefined()
			profile!.model!.awsUseCrossRegionInference!.should.equal(true)
			profile!.model!.requestTimeoutMs!.should.equal(5000)
			profile!.model!.openAiHeaders!.should.deepEqual({ "x-team": "core" })
		})

		it("should reject secret keys in the model section", () => {
			const profile = validateProjectProfile({ model: { awsAccessKey: "AKIA...", awsRegion: "us-east-1" } }, "test")
			should(profile).not.be.undefined()
			should((profile!.model as any).awsAccessKey).be.undefined()
			profile!.model!.awsRegion!.should.equal("us-east-1")
		})

		it("should ignore invalid projectId values", () => {
			const profile = validateProjectProfile({ projectId: 42 }, "test")
			should(profile).not.be.undefined()
			should(profile!.projectId).be.undefined()
		})

		it("should stringify number/boolean meta values and drop objects", () => {
			const profile = validateProjectProfile(
				{ meta: { version: 2, released: true, nested: { bad: true } } },
				"test",
			)
			should(profile).not.be.undefined()
			profile!.meta!.version.should.equal("2")
			profile!.meta!.released.should.equal("true")
			should(profile!.meta!.nested).be.undefined()
		})

		it("should ignore non-string-array skills/rules", () => {
			const profile = validateProjectProfile({ skills: [1, 2], rules: "network" }, "test")
			should(profile).not.be.undefined()
			should(profile!.skills).be.undefined()
			should(profile!.rules).be.undefined()
		})

		it("should trim and drop empty skill/rule names", () => {
			const profile = validateProjectProfile({ skills: [" adr-process ", "", "  "] }, "test")
			should(profile).not.be.undefined()
			profile!.skills!.should.deepEqual(["adr-process"])
		})
	})

	describe("loadProjectProfile", () => {
		let tmpDir: string

		beforeEach(async () => {
			tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "evercline-profile-test-"))
		})

		afterEach(async () => {
			await fs.rm(tmpDir, { recursive: true, force: true })
		})

		it("should return undefined when the workspace path is undefined", async () => {
			should(await loadProjectProfile(undefined)).be.undefined()
		})

		it("should return undefined when the file does not exist", async () => {
			should(await loadProjectProfile(tmpDir)).be.undefined()
		})

		it("should load and validate a profile from .evercline/project.json", async () => {
			const profilePath = getProjectProfilePath(tmpDir)
			profilePath.should.equal(path.join(tmpDir, PROJECT_PROFILE_DIR, PROJECT_PROFILE_FILENAME))

			await fs.mkdir(path.dirname(profilePath), { recursive: true })
			await fs.writeFile(
				profilePath,
				JSON.stringify({
					projectId: "sonic-optic",
					model: { awsRegion: "us-west-2" },
				}),
				"utf8",
			)

			const profile = await loadProjectProfile(tmpDir)
			should(profile).not.be.undefined()
			profile!.projectId!.should.equal("sonic-optic")
			profile!.model!.awsRegion!.should.equal("us-west-2")
		})

		it("should return undefined for malformed JSON without throwing", async () => {
			const profilePath = getProjectProfilePath(tmpDir)
			await fs.mkdir(path.dirname(profilePath), { recursive: true })
			await fs.writeFile(profilePath, "{ not valid json", "utf8")

			should(await loadProjectProfile(tmpDir)).be.undefined()
		})

		it("should resolve git tokens when loading a profile", async () => {
			await writeGitDir(tmpDir, "feat/tracking", "git@github.com:Sonic-Web-Dev/evercline.git")
			const profilePath = getProjectProfilePath(tmpDir)
			await fs.mkdir(path.dirname(profilePath), { recursive: true })
			await fs.writeFile(
				profilePath,
				JSON.stringify({
					projectId: "evercline",
					meta: { branch: "${git.branch}", repo: "${git.repo}" },
				}),
				"utf8",
			)

			const profile = await loadProjectProfile(tmpDir)
			should(profile).not.be.undefined()
			profile!.meta!.branch.should.equal("feat/tracking")
			profile!.meta!.repo.should.equal("Sonic-Web-Dev/evercline")
		})
	})

	describe("resolveProfileTokens", () => {
		let tmpDir: string

		beforeEach(async () => {
			tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "evercline-token-test-"))
		})

		afterEach(async () => {
			await fs.rm(tmpDir, { recursive: true, force: true })
		})

		it("should return the profile unchanged when no tokens are present", async () => {
			const profile = { projectId: "static", meta: { team: "platform" } }
			const resolved = await resolveProfileTokens(profile, tmpDir)
			resolved.should.deepEqual(profile)
		})

		it("should resolve ${git.branch} and ${git.repo} in a normal repo", async () => {
			await writeGitDir(tmpDir, "feat/project-profile", "https://github.com/Sonic-Web-Dev/evercline.git")
			const resolved = await resolveProfileTokens(
				{ projectId: "${git.repo}", meta: { branch: "${git.branch}" } },
				tmpDir,
			)
			resolved.projectId!.should.equal("Sonic-Web-Dev/evercline")
			resolved.meta!.branch.should.equal("feat/project-profile")
		})

		it("should parse ssh remote URLs", async () => {
			await writeGitDir(tmpDir, "main", "git@github.com:owner/repo.git")
			const resolved = await resolveProfileTokens({ meta: { repo: "${git.repo}" } }, tmpDir)
			resolved.meta!.repo.should.equal("owner/repo")
		})

		it("should resolve a short commit hash when HEAD is detached", async () => {
			await writeGitDir(tmpDir, undefined, "git@github.com:owner/repo.git", "0123456789abcdef0123456789abcdef01234567")
			const resolved = await resolveProfileTokens({ meta: { branch: "${git.branch}" } }, tmpDir)
			resolved.meta!.branch.should.equal("01234567")
		})

		it("should resolve tokens through a linked worktree .git file", async () => {
			// Primary repo holds the shared config
			const primary = path.join(tmpDir, "primary")
			await writeGitDir(primary, "main", "git@github.com:owner/repo.git")
			// Worktree git dir lives under primary/.git/worktrees/wt
			const worktreeGitDir = path.join(primary, ".git", "worktrees", "wt")
			await fs.mkdir(worktreeGitDir, { recursive: true })
			await fs.writeFile(path.join(worktreeGitDir, "HEAD"), "ref: refs/heads/feat/wt-branch\n", "utf8")
			await fs.writeFile(path.join(worktreeGitDir, "commondir"), "../..\n", "utf8")
			// Workspace is the linked worktree: .git is a file pointing at the gitdir
			const worktree = path.join(tmpDir, "wt")
			await fs.mkdir(worktree, { recursive: true })
			await fs.writeFile(path.join(worktree, ".git"), `gitdir: ${worktreeGitDir}\n`, "utf8")

			const resolved = await resolveProfileTokens(
				{ meta: { branch: "${git.branch}", repo: "${git.repo}" } },
				worktree,
			)
			resolved.meta!.branch.should.equal("feat/wt-branch")
			resolved.meta!.repo.should.equal("owner/repo")

			const headPath = await getGitHeadPath(worktree)
			should(headPath).not.be.undefined()
			headPath!.should.equal(path.join(worktreeGitDir, "HEAD"))
		})

		it("should drop entries with unresolvable tokens instead of sending them literally", async () => {
			// No .git directory at all
			const resolved = await resolveProfileTokens(
				{ projectId: "${git.repo}", meta: { branch: "${git.branch}", team: "platform" } },
				tmpDir,
			)
			should(resolved.projectId).be.undefined()
			should(resolved.meta!.branch).be.undefined()
			resolved.meta!.team.should.equal("platform")
		})

		it("should return undefined from getGitHeadPath for a non-git workspace", async () => {
			should(await getGitHeadPath(tmpDir)).be.undefined()
		})
	})

	describe("sanitizeRequestMetadata", () => {
		it("should replace disallowed characters with underscores", () => {
			const result = sanitizeRequestMetadata({ "key<>!": "value|&;" })
			result.should.deepEqual({ "key___": "value___" })
		})

		it("should cap at 16 pairs", () => {
			const entries: Record<string, string> = {}
			for (let i = 0; i < 20; i++) {
				entries[`key${i}`] = `value${i}`
			}
			const result = sanitizeRequestMetadata(entries)
			Object.keys(result).should.have.length(16)
		})

		it("should truncate keys and values to 256 characters", () => {
			const longKey = "k".repeat(300)
			const longValue = "v".repeat(300)
			const result = sanitizeRequestMetadata({ [longKey]: longValue })
			const [key] = Object.keys(result)
			key.should.have.length(256)
			result[key].should.have.length(256)
		})
	})

	describe("buildProjectRequestMetadata", () => {
		it("should return undefined when no identity exists", () => {
			should(buildProjectRequestMetadata(undefined, undefined)).be.undefined()
			should(buildProjectRequestMetadata(undefined, {})).be.undefined()
		})

		it("should include projectId and meta entries", () => {
			const result = buildProjectRequestMetadata("sonic-optic", { version: "1.0.0" })
			should(result).not.be.undefined()
			result!.projectId.should.equal("sonic-optic")
			result!.version.should.equal("1.0.0")
		})

		it("should let projectId win over a meta key of the same name", () => {
			const result = buildProjectRequestMetadata("real-project", { projectId: "spoofed" })
			should(result).not.be.undefined()
			result!.projectId.should.equal("real-project")
		})

		it("should include meta-only metadata when no projectId is set", () => {
			const result = buildProjectRequestMetadata(undefined, { team: "platform" })
			should(result).not.be.undefined()
			result!.team.should.equal("platform")
		})
	})
})
