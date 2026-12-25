import { strict as assert } from "node:assert"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AwsBedrockHandler } from "@core/api/providers/bedrock"
import { getGlobalClineRules } from "@core/context/instructions/user-instructions/cline-rules"
import { discoverAvailableSkills, getSkillContent } from "@core/context/instructions/user-instructions/skills"
import { Controller } from "@core/controller"
import { updateApiConfigurationPartial } from "@core/controller/models/updateApiConfigurationPartial"
import { Task } from "@core/task"
import { getStreamIdleTimeoutMs, StreamCancelledError, StreamIdleTimeoutError } from "@core/task/StreamChunkCoordinator"
import { UpdateApiConfigurationPartialRequest } from "@shared/proto/cline/models"
import { afterEach, describe, it } from "mocha"
import sinon from "sinon"
import * as disk from "../disk"
import { validateProjectProfile } from "../project-profile"
import { StateManager } from "../StateManager"

describe("Project profile integration", () => {
	afterEach(() => sinon.restore())

	function setupSettings() {
		const write = sinon.spy()
		const manager = Reflect.construct(StateManager, [
			{
				globalStateBackingStore: { setBatch: write },
				secrets: { setBatch: sinon.spy() },
				workspaceState: { setBatch: sinon.spy() },
			},
		]) as StateManager
		const defaults = {
			planModeApiModelId: "global-plan",
			actModeApiModelId: "global-act",
			planModeApiProvider: "openrouter",
			awsRegion: "us-east-1",
		}
		const model = {
			planModeApiModelId: "project-plan",
			actModeApiModelId: "project-act",
			planModeApiProvider: "bedrock",
			awsRegion: "us-east-2",
			openAiHeaders: { team: "project" },
		}
		Object.assign(manager, {
			isInitialized: true,
			globalStateCache: { ...defaults },
			projectProfileCache: validateProjectProfile({ model }, "test"),
		})
		sinon.stub(StateManager, "get").returns(manager)
		const controller = { stateManager: manager, postStateToWebview: sinon.stub().resolves() } as unknown as Controller
		return { manager, controller, write, defaults, model }
	}

	it("does not persist echoed profile fields on a full settings update", async () => {
		const { manager, defaults, model, write } = setupSettings()
		const config = structuredClone(manager.getApiConfiguration())
		assert.equal(config.planModeApiModelId, model.planModeApiModelId)
		manager.setApiConfiguration({ ...config, requestTimeoutMs: 12345 })
		await manager.flushPendingState()
		sinon.assert.calledOnceWithExactly(write, { requestTimeoutMs: 12345 })
		Object.assign(manager, { projectProfileCache: undefined })
		assert.deepEqual(manager.getAllGlobalStateEntries(), { ...defaults, requestTimeoutMs: 12345 })
		assert.equal(manager.getApiConfiguration().actModeApiModelId, defaults.actModeApiModelId)
	})

	it("keeps remote policy above project pins during unrelated updates", async () => {
		const { manager } = setupSettings()
		manager.setRemoteConfigField("planModeApiProvider", "anthropic")
		manager.setApiConfiguration({ requestTimeoutMs: 12345 })
		await manager.flushPendingState()
		assert.equal(manager.getApiConfiguration().planModeApiProvider, "anthropic")
		manager.clearRemoteConfig()
		assert.equal(manager.getApiConfiguration().planModeApiProvider, "bedrock")
	})

	it("persists only provider changes on authentication and keeps the project pin active", async () => {
		const { manager, controller, write, defaults } = setupSettings()
		await Controller.prototype.handleRequestyCallback.call(controller, "test-only")
		await manager.flushPendingState()
		sinon.assert.calledOnceWithExactly(write, { planModeApiProvider: "requesty", actModeApiProvider: "requesty" })
		assert.equal(manager.getApiConfiguration().planModeApiProvider, "bedrock")
		Object.assign(manager, { projectProfileCache: undefined })
		assert.equal(manager.getApiConfiguration().planModeApiProvider, "requesty")
		assert.equal(manager.getApiConfiguration().planModeApiModelId, defaults.planModeApiModelId)
	})

	it("updates only the masked global preference without changing effective project settings", async () => {
		const { manager, controller, write, defaults } = setupSettings()
		await updateApiConfigurationPartial(
			controller,
			UpdateApiConfigurationPartialRequest.create({
				updateMask: ["actModeApiModelId"],
				apiConfiguration: { actModeApiModelId: "new-act", planModeApiModelId: "ignored" },
			}),
		)
		await manager.flushPendingState()
		sinon.assert.calledOnceWithExactly(write, { actModeApiModelId: "new-act" })
		assert.equal(manager.getApiConfiguration().actModeApiModelId, "project-act")
		Object.assign(manager, { projectProfileCache: undefined })
		assert.equal(manager.getApiConfiguration().actModeApiModelId, "new-act")
		assert.equal(manager.getApiConfiguration().planModeApiModelId, defaults.planModeApiModelId)
	})

	for (const reason of ["cancel", "timeout"]) {
		it(`targets the original provider on ${reason} after handler replacement`, async () => {
			const clock = sinon.useFakeTimers()
			const controller = new AbortController()
			const originalAbort = sinon.spy()
			const replacementAbort = sinon.spy()
			const next = sinon.stub().returns(new Promise(() => {}))
			const task = Object.assign(Object.create(Task.prototype), {
				activeStreamAbortController: controller,
				api: {
					abort: originalAbort,
					createMessage: () => ({ [Symbol.asyncIterator]: () => ({ next }) }),
				},
			}) as Task
			const stream = task["createRequestStream"]("test", [])
			const rejected = assert.rejects(stream.next(), reason === "cancel" ? StreamCancelledError : StreamIdleTimeoutError)
			await clock.tickAsync(0)
			sinon.assert.calledOnce(next)
			task.api = { ...task.api, abort: replacementAbort }
			if (reason === "cancel") {
				controller.abort()
			} else {
				await clock.tickAsync(getStreamIdleTimeoutMs())
			}
			await rejected
			sinon.assert.calledOnce(originalAbort)
			sinon.assert.notCalled(replacementAbort)
		})
	}

	for (const count of [14, 15, 16, 20]) {
		it(`reserves both Bedrock identifiers with ${count} numeric keys`, () => {
			const custom = Object.fromEntries(Array.from({ length: count }, (_, i) => [String(i), "value"]))
			const handler = new AwsBedrockHandler({
				projectId: "project",
				ulid: "task",
				projectMeta: { ...custom, projectId: "ignored", taskUlid: "ignored" },
			})
			const metadata = handler["getRequestMetadata"]()
			assert.ok(metadata)
			assert.equal(Object.keys(metadata).length, 16)
			assert.equal(metadata.projectId, "project")
			assert.equal(metadata.taskUlid, "task")
			assert.equal(metadata["13"], "value")
		})
	}

	it("leaves unused attribution slots available for custom metadata", () => {
		const projectMeta = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`key${i}`, "value"]))
		for (const options of [{}, { ulid: "task" }, { projectId: "project" }, { projectId: "project", ulid: "task" }]) {
			const handler = new AwsBedrockHandler({ ...options, projectMeta })
			const metadata = handler["getRequestMetadata"]()
			assert.ok(metadata)
			assert.equal(Object.keys(metadata).length, 16)
			assert.equal(metadata.projectId, options.projectId)
			assert.equal(metadata.taskUlid, options.ulid)
		}
	})

	it("distinguishes omitted and empty skill lists and preserves a same-named local skill", async () => {
		const root = await mkdtemp(join(tmpdir(), "evercline-skills-"))
		try {
			const directories = [
				{ path: join(root, "local"), source: "project" as const },
				{ path: join(root, "global"), source: "global" as const },
			]
			sinon.stub(disk, "getSkillsDirectoriesForScan").returns(directories)
			for (const dir of directories) {
				for (const name of ["shared", `${dir.source}-only`]) {
					await mkdir(join(dir.path, name), { recursive: true })
					await writeFile(join(dir.path, name, "SKILL.md"), `---\nname: ${name}\ndescription: example\n---\n${name}`)
				}
			}
			const all = await discoverAvailableSkills(root)
			assert.deepEqual(all.map((skill) => skill.name).sort(), ["global-only", "project-only", "shared"])
			const profile = validateProjectProfile({ skills: [] }, "test")
			const local = await discoverAvailableSkills(root, { globalSkillsWhitelist: profile?.skills })
			assert.deepEqual(local.map((skill) => skill.name).sort(), ["project-only", "shared"])
			assert.ok(local.every((skill) => skill.source === "project"))
			assert.equal(await getSkillContent("global-only", local), null)
			const selected = await discoverAvailableSkills(root, { globalSkillsWhitelist: ["global-only"] })
			assert.ok(selected.some((skill) => skill.name === "global-only" && skill.source === "global"))
			assert.ok(selected.some((skill) => skill.name === "shared" && skill.source === "project"))
		} finally {
			await rm(root, { recursive: true, force: true })
		}
	})

	it("matches extensionless and explicit global rule names and respects an empty list", async () => {
		const root = await mkdtemp(join(tmpdir(), "evercline-rules-"))
		try {
			setupSettings()
			await writeFile(join(root, "network.md"), "Network instructions")
			await writeFile(join(root, "storage.md"), "Storage instructions")
			const load = async (globalRulesWhitelist?: string[]) =>
				(await getGlobalClineRules(root, {}, { globalRulesWhitelist })).instructions
			assert.ok((await load())?.includes("Storage instructions"))
			const bare = await load(["network"])
			assert.ok(bare)
			assert.ok(bare.includes("Network instructions"))
			assert.ok(!bare.includes("Storage instructions"))
			assert.equal(await load(["network.md"]), bare)
			assert.equal(await load([]), undefined)
		} finally {
			await rm(root, { recursive: true, force: true })
		}
	})
})
