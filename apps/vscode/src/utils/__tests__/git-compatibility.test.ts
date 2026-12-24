import assert from "assert/strict"
import { expect } from "chai"
import fs from "fs/promises"
import os from "os"
import path from "path"
import proxyquire from "proxyquire"
import { simpleGit } from "simple-git"
import type CheckpointTracker from "../../integrations/checkpoints/CheckpointTracker"
import { createWorktree, deleteWorktree, getAvailableBranches, getGitRootPath, listWorktrees } from "../git-worktree"

describe("legacy Git dependency compatibility", function () {
	this.timeout(20_000)
	let directory: string
	let workspace: string
	let configDirectory: string
	let savedGitConfigGlobal: string | undefined
	let savedGitConfigSystem: string | undefined

	before(async () => {
		// Windows runners ship a global core.autocrlf=true, which any git repo
		// created during the test (including the checkpoint shadow repo, whose
		// config the production code controls) would inherit, rewriting
		// checked-out fixtures to CRLF and breaking byte-exact assertions.
		// Isolate the whole suite from the host's global/system git config.
		configDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "cline-git-compatibility-config-"))
		const globalConfigPath = path.join(configDirectory, "gitconfig")
		await fs.writeFile(globalConfigPath, "[core]\n\tautocrlf = false\n")
		savedGitConfigGlobal = process.env.GIT_CONFIG_GLOBAL
		savedGitConfigSystem = process.env.GIT_CONFIG_SYSTEM
		process.env.GIT_CONFIG_GLOBAL = globalConfigPath
		process.env.GIT_CONFIG_SYSTEM = os.devNull
	})

	after(async () => {
		if (savedGitConfigGlobal === undefined) {
			delete process.env.GIT_CONFIG_GLOBAL
		} else {
			process.env.GIT_CONFIG_GLOBAL = savedGitConfigGlobal
		}
		if (savedGitConfigSystem === undefined) {
			delete process.env.GIT_CONFIG_SYSTEM
		} else {
			process.env.GIT_CONFIG_SYSTEM = savedGitConfigSystem
		}
		await fs.rm(configDirectory, { recursive: true, force: true })
	})

	beforeEach(async () => {
		directory = await fs.mkdtemp(path.join(os.tmpdir(), "cline-git-compatibility-"))
		workspace = path.join(directory, "workspace with spaces")
		await fs.mkdir(workspace)
		await simpleGit(workspace)
			.init()
			.addConfig("user.name", "Cline Test")
			.addConfig("user.email", "test@cline.invalid")
			.addConfig("commit.gpgSign", "false")
			// Redundant with the suite-level GIT_CONFIG_GLOBAL isolation, but
			// keeps the workspace repo deterministic if that isolation changes.
			.addConfig("core.autocrlf", "false")
		await fs.writeFile(path.join(workspace, "example.txt"), "original\n")
		await simpleGit(workspace).add("example.txt").commit("initial", { "--no-verify": null })
	})

	afterEach(async () => {
		await fs.rm(directory, { recursive: true, force: true })
	})

	it("reads status, branches and remotes and creates/removes legacy worktrees", async () => {
		const git = simpleGit(workspace)
		const currentBranch = (await git.branchLocal()).current
		await git.branch(["feature/compatibility"])
		await git.addRemote("origin", "https://example.invalid/project.git")
		await git.raw(["update-ref", "refs/remotes/origin/remote-feature", "HEAD"])
		await fs.writeFile(path.join(workspace, "example.txt"), "changed\n")

		expect((await git.status()).modified).to.include("example.txt")
		expect(await git.getRemotes(true)).to.deep.equal([
			{
				name: "origin",
				refs: { fetch: "https://example.invalid/project.git", push: "https://example.invalid/project.git" },
			},
		])
		// Git reports forward-slash paths on every platform; realpath uses the
		// native separator on Windows. Compare separator-normalized values.
		const normalize = (value: string | null | undefined) => value?.replaceAll("\\", "/")
		expect(normalize(await getGitRootPath(workspace))).to.equal(normalize(await fs.realpath(workspace)))
		expect(await getAvailableBranches(workspace)).to.deep.equal({
			localBranches: ["feature/compatibility"],
			remoteBranches: ["origin/remote-feature"],
			currentBranch,
		})

		const worktreePath = path.join(directory, "feature worktree")
		const created = await createWorktree(workspace, worktreePath, { branch: "feature/compatibility" })
		expect(created.success, created.message).to.equal(true)
		expect((await listWorktrees(workspace)).worktrees.map((worktree) => worktree.branch)).to.have.members([
			currentBranch,
			"feature/compatibility",
		])
		const removed = await deleteWorktree(workspace, worktreePath)
		expect(removed.success, removed.message).to.equal(true)
		expect((await listWorktrees(workspace)).worktrees).to.have.length(1)
	})

	it("creates and restores checkpoints without changing the user's repository history", async () => {
		const shadowDirectory = path.join(directory, "shadow")
		await fs.mkdir(shadowDirectory)
		const shadowPath = path.join(shadowDirectory, ".git")
		const telemetry = { telemetryService: { captureCheckpointUsage: () => {} } }
		const load = proxyquire.noCallThru()
		const { GitOperations } = load("../../integrations/checkpoints/CheckpointGitOperations", {
			"@/services/telemetry": telemetry,
		}) as typeof import("../../integrations/checkpoints/CheckpointGitOperations")
		const { default: Tracker } = load("../../integrations/checkpoints/CheckpointTracker", {
			"@/services/telemetry": telemetry,
			"@core/controller/checkpoints/subscribeToCheckpoints": { sendCheckpointEvent: async () => {} },
			"./CheckpointGitOperations": { GitOperations },
			"./CheckpointUtils": {
				getShadowGitPath: async () => shadowPath,
				hashWorkingDir: () => "compatibility",
				validateWorkspacePath: async () => {},
			},
			"./CheckpointLockUtils": {
				tryAcquireCheckpointLockWithRetry: async () => ({ acquired: false, skipped: true }),
				releaseCheckpointLock: async () => {},
			},
		}) as { default: typeof CheckpointTracker }
		const git = simpleGit(workspace)
		const userHead = await git.revparse(["HEAD"])
		const originalIndex = await fs.readFile(path.join(workspace, ".git", "index"))
		const tracker = await Tracker.create("dependency-test", true, workspace)
		assert.ok(tracker)
		// Pin the shadow repository's line-ending behavior with local repo
		// config (highest precedence). Windows runners ship a host git config
		// with core.autocrlf=true, and env-level isolation has proven
		// unreliable for git processes spawned by the production code, which
		// would rewrite restored fixtures to CRLF and break byte-exact
		// assertions.
		await simpleGit(shadowDirectory).addConfig("core.autocrlf", "false")
		const originalCheckpoint = await tracker.commit()
		assert.ok(originalCheckpoint)
		await fs.writeFile(path.join(workspace, "example.txt"), "checkpoint change\n")
		await fs.writeFile(path.join(workspace, "new file.txt"), "new content\n")
		const changedCheckpoint = await tracker.commit()
		assert.ok(changedCheckpoint)
		expect(changedCheckpoint).not.to.equal(originalCheckpoint)
		expect(await tracker.getDiffCount(originalCheckpoint, changedCheckpoint)).to.equal(2)
		expect(
			(await tracker.getDiffSet(originalCheckpoint, changedCheckpoint)).map(({ relativePath, before, after }) => ({
				relativePath,
				before,
				after,
			})),
		).to.deep.equal([
			{ relativePath: "example.txt", before: "original\n", after: "checkpoint change\n" },
			{ relativePath: "new file.txt", before: "", after: "new content\n" },
		])

		await tracker.resetHead(originalCheckpoint)
		expect(await fs.readFile(path.join(workspace, "example.txt"), "utf8")).to.equal("original\n")
		expect(
			await fs.access(path.join(workspace, "new file.txt")).then(
				() => true,
				() => false,
			),
		).to.equal(false)
		await tracker.resetHead(changedCheckpoint)
		expect(await fs.readFile(path.join(workspace, "example.txt"), "utf8")).to.equal("checkpoint change\n")
		expect(await fs.readFile(path.join(workspace, "new file.txt"), "utf8")).to.equal("new content\n")
		expect(await git.revparse(["HEAD"])).to.equal(userHead)
		expect(await fs.readFile(path.join(workspace, ".git", "index"))).to.deep.equal(originalIndex)
	})

	it("keeps the dependency's default abbreviated-option protection enabled", async () => {
		await assert.rejects(simpleGit(workspace).raw(["status", "--porcel"]), /abbreviated.*option/i)
	})
})
