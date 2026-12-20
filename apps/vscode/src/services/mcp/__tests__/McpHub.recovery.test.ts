import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import * as diskModule from "@core/storage/disk"
import { StateManager } from "@core/storage/StateManager"
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { afterEach, beforeEach, describe, it } from "mocha"
import sinon from "sinon"
import { mockFetchForTesting } from "@/shared/net"
import { McpHub } from "../McpHub"
import { updateMcpSettingsFile } from "../McpSettingsStore"

// Real SDK client/HTTP transport, fake OAuth provider and proxy-aware fetch boundary.
describe("McpHub transport identity and authentication recovery", () => {
	let hub: McpHub
	let sandbox: sinon.SinonSandbox
	let directory: string
	let callCount: number
	let resultStatus: number
	let resultBody: unknown
	let oauth: { getOrCreateProvider: sinon.SinonStub; clearServerAuth: sinon.SinonStub; startOAuthFlow: sinon.SinonStub }
	const serverConfig = { type: "streamableHttp", url: "https://mcp.example.test/mcp", timeout: 60 }
	const fakeFetch: typeof globalThis.fetch = async (_input, init) => {
		if (init?.method === "GET") return new Response(null, { status: 405 })
		const request = JSON.parse(String(init?.body))
		if (request.method === "tools/call") {
			callCount++
			if (resultStatus !== 200) return new Response("denied", { status: resultStatus })
		}
		if (request.id === undefined) return new Response(null, { status: 202 })
		const result =
			request.method === "initialize"
				? {
						protocolVersion: "2024-11-05",
						capabilities: { tools: {}, resources: {}, prompts: {} },
						serverInfo: { name: "fake", version: "1" },
					}
				: request.method === "tools/call"
					? resultBody
					: { tools: [], resources: [], resourceTemplates: [], prompts: [] }
		return Response.json({ jsonrpc: "2.0", id: request.id, result })
	}
	beforeEach(async () => {
		sandbox = sinon.createSandbox()
		directory = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-recovery-"))
		const file = path.join(directory, "cline_mcp_settings.json")
		await fs.writeFile(file, JSON.stringify({ mcpServers: { recovery: serverConfig } }))
		sandbox.stub(diskModule, "getMcpSettingsFilePath").resolves(file)
		sandbox.stub(StateManager, "get").returns({ getRemoteConfigSettings: () => ({}) } as StateManager)
		oauth = {
			getOrCreateProvider: sinon
				.stub()
				.resolves({ tokens: async () => ({ access_token: "fake-token", token_type: "Bearer" }) }),
			clearServerAuth: sinon.stub().resolves(),
			startOAuthFlow: sinon.stub().resolves(),
		}
		hub = Object.create(McpHub.prototype)
		Object.assign(hub, {
			connections: [],
			getSettingsDirectoryPath: async () => directory,
			clientVersion: "3.89.2",
			mcpOAuthManager: oauth,
			telemetryService: { captureMcpToolCall: sinon.stub() },
			reconnectHandlers: new Map(),
			activeReconnectHandlers: new Set(),
			serversRequiringFreshOAuth: new Set(),
			fileWatchers: new Map(),
		})
		sandbox.stub(hub as any, "notifyWebviewOfServerChanges").resolves()
		callCount = 0
		resultStatus = 200
		resultBody = { content: [{ type: "text", text: "ok" }] }
	})
	afterEach(async () => {
		await hub.dispose()
		sandbox.restore()
		await fs.rm(directory, { recursive: true, force: true })
	})
	const connect = () => (hub as any).connectToServer("recovery", serverConfig, "internal")

	it("preserves tool UID through transport reconnect and retires it on genuine removal", async () =>
		mockFetchForTesting(fakeFetch, async () => {
			await connect()
			const uid = hub.connections[0].server.uid!
			const handler = (hub as any).reconnectHandlers.get("recovery")
			handler.callbacks.delay = async () => {}
			await handler.handleError(new Error("temporary network loss"))
			assert.equal(hub.connections[0].server.uid, uid)
			assert.equal(McpHub.getMcpServerByKey(uid), "recovery")
			await hub.callTool(McpHub.getMcpServerByKey(uid), "tool", {}, "task")
			assert.equal(callCount, 1)
			await hub.updateServerConnectionsRPC({})
			assert.equal(McpHub.getMcpServerByKey(uid), uid)
			await connect()
			assert.notEqual(hub.connections[0].server.uid, uid)
		}))

	it("marks a post-auth HTTP 401 disconnected and exposes Authenticate without replaying the tool", async () =>
		mockFetchForTesting(fakeFetch, async () => {
			await connect()
			const connection = hub.connections[0]
			// Reproduce the SDK's completed-auth circuit-breaker branch after successful token exchange.
			;(connection.transport as any)._hasCompletedAuthFlow = true
			resultStatus = 401
			await assert.rejects(hub.callTool("recovery", "write_record", {}, "task"))
			assert.equal(callCount, 1)
			assert.equal(connection.server.status, "disconnected")
			assert.equal(connection.server.oauthRequired, true)
			assert.equal(connection.server.oauthAuthStatus, "unauthenticated")
			assert.match(connection.server.error!, /requires authentication/)
			assert.ok((hub as any).notifyWebviewOfServerChanges.called)
			const restart = sandbox.stub(hub, "restartConnection").resolves()
			await hub.initiateOAuth("recovery")
			assert.ok(oauth.clearServerAuth.calledOnce)
			assert.ok(restart.calledOnce)
			assert.ok(oauth.startOAuthFlow.calledOnce)
			assert.equal(callCount, 1)
		}))

	it("recognizes typed UnauthorizedError but not error text or tool result messages", async () =>
		mockFetchForTesting(fakeFetch, async () => {
			await connect()
			const connection = hub.connections[0]
			assert.equal(await (hub as any).handleAuthenticationError(connection, new Error("401 unauthorized")), false)
			assert.equal(
				await (hub as any).handleAuthenticationError(connection, new StreamableHTTPError(403, "forbidden")),
				false,
			)
			resultBody = { isError: true, content: [{ type: "text", text: "401 authentication required" }] }
			const result = await hub.callTool("recovery", "tool", {}, "task")
			assert.equal(result.isError, true)
			assert.equal(connection.server.status, "connected")
			assert.equal(await (hub as any).handleAuthenticationError(connection, new UnauthorizedError()), true)
			assert.equal(connection.server.oauthAuthStatus, "unauthenticated")
		}))

	it("does not replace authentication-required state with connected after an initialization race", async () => {
		sandbox.stub(Client.prototype, "connect").callsFake(async (transport) => {
			await transport.onerror!(new StreamableHTTPError(401, "auth expired during initialization"))
		})
		await connect()
		assert.equal(hub.connections[0].server.status, "disconnected")
		assert.equal(hub.connections[0].server.oauthAuthStatus, "unauthenticated")
	})

	it("serializes a watcher reconciliation with an RPC while OAuth provider creation is pending", async () =>
		mockFetchForTesting(fakeFetch, async () => {
			let release!: () => void
			let started!: () => void
			const waiting = new Promise<void>((resolve) => {
				started = resolve
			})
			const provider = await oauth.getOrCreateProvider()
			oauth.getOrCreateProvider.resetHistory()
			oauth.getOrCreateProvider.callsFake(async () => {
				started()
				await new Promise<void>((resolve) => {
					release = resolve
				})
				return provider
			})
			const config = { ...serverConfig, type: "streamableHttp" as const, transportType: undefined }
			const rpc = hub.updateServerConnectionsRPC({ recovery: config })
			await waiting
			const watcher = hub.updateServerConnections({ recovery: config })
			release()
			await Promise.all([rpc, watcher])
			assert.equal(oauth.getOrCreateProvider.callCount, 1)
			assert.equal(hub.connections.length, 1)
		}))

	it("does not resurrect a server disabled while reconnect transport close is pending", async () =>
		mockFetchForTesting(fakeFetch, async () => {
			await connect()
			const transport = hub.connections[0].transport
			const handler = (hub as any).reconnectHandlers.get("recovery")
			handler.callbacks.delay = async () => {}
			let release!: () => void
			let started!: () => void
			const waiting = new Promise<void>((resolve) => {
				started = resolve
			})
			const originalClose = transport.close.bind(transport)
			const close = sandbox.stub(transport, "close")
			close.onFirstCall().callsFake(async () => {
				started()
				await new Promise<void>((resolve) => {
					release = resolve
				})
				await originalClose()
			})
			close.callsFake(originalClose)
			const reconnect = handler.handleError(new Error("temporary loss"))
			await waiting
			const disable = hub.updateServerConnectionsRPC({
				recovery: { ...serverConfig, type: "streamableHttp", transportType: undefined, disabled: true },
			})
			release()
			await Promise.all([reconnect, disable])
			assert.equal(hub.connections.length, 1)
			assert.equal(hub.connections[0].server.disabled, true)
			assert.equal(hub.connections[0].server.status, "disconnected")
		}))

	it("retries an OAuth provider failure before the connection object is inserted", async () =>
		mockFetchForTesting(fakeFetch, async () => {
			await connect()
			const handler = (hub as any).reconnectHandlers.get("recovery")
			handler.callbacks.delay = async () => {}
			oauth.getOrCreateProvider.onSecondCall().rejects(new Error("temporary provider failure"))
			await handler.handleError(new Error("temporary loss"))
			assert.equal(oauth.getOrCreateProvider.callCount, 3)
			assert.equal(hub.connections[0].server.status, "connected")
		}))

	it("does not resurrect a removed server during backoff after an early connection failure", async () =>
		mockFetchForTesting(fakeFetch, async () => {
			await connect()
			const uid = hub.connections[0].server.uid!
			const handler = (hub as any).reconnectHandlers.get("recovery")
			let delays = 0
			handler.callbacks.delay = async () => {
				if (++delays === 2) await hub.updateServerConnectionsRPC({})
			}
			oauth.getOrCreateProvider.onSecondCall().rejects(new Error("temporary provider failure"))
			await handler.handleError(new Error("temporary loss"))
			assert.equal(oauth.getOrCreateProvider.callCount, 2)
			assert.equal(hub.connections.length, 0)
			assert.equal(McpHub.getMcpServerByKey(uid), uid)
		}))

	it("processes an atomic settings edit once and retains unchanged stdio build watchers", async function () {
		this.timeout(5000)
		const config = { type: "stdio", command: "node", args: ["build/index.js"], timeout: 60 }
		const file = await hub.getMcpSettingsFilePath()
		await fs.writeFile(file, JSON.stringify({ mcpServers: { local: config } }))
		const close = sinon.stub().resolves()
		Object.assign(hub, {
			settingsRefresh: Promise.resolve(),
			connections: [
				{
					server: { name: "local", config: JSON.stringify(config), status: "connected", tools: [] },
					client: { close: async () => {} },
					transport: { close: async () => {} },
				},
			],
			fileWatchers: new Map([["local", { close }]]),
		})
		await (hub as any).watchMcpSettingsFile()
		const watcher = (hub as any).settingsWatcher
		await new Promise<void>((resolve) => watcher.once("ready", resolve))
		const refresh = sandbox.spy(hub, "updateServerConnections")
		const changed = new Promise<void>((resolve) => watcher.once("change", resolve))
		await updateMcpSettingsFile(file, (document) => {
			document.mcpServers.local.timeout = 90
		})
		await changed
		await (hub as any).settingsRefresh
		assert.equal(close.callCount, 0)
		assert.equal(JSON.parse(hub.connections[0].server.config).timeout, 90)
		await new Promise((resolve) => setTimeout(resolve, 350))
		assert.equal(refresh.callCount, 1)
	})

	it("redacts typed authentication response bodies from tool errors and telemetry", async () =>
		mockFetchForTesting(fakeFetch, async () => {
			await connect()
			const connection = hub.connections[0]
			sandbox.stub(connection.client, "request").rejects(new StreamableHTTPError(401, "sensitive-token-sentinel"))
			await assert.rejects(hub.callTool("recovery", "tool", {}, "task"), (error: Error) => {
				assert.match(error.message, /authentication required/)
				assert.ok(!error.message.includes("sensitive-token-sentinel"))
				return true
			})
			assert.ok(!JSON.stringify((hub as any).telemetryService.captureMcpToolCall.args).includes("sensitive-token-sentinel"))
			assert.ok(!connection.server.error!.includes("sensitive-token-sentinel"))
		}))

	it("does not install a settings watcher when asynchronous initialization finishes after disposal", async () => {
		let release!: (directory: string) => void
		const waiting = new Promise<string>((resolve) => {
			release = resolve
		})
		Object.assign(hub, { getSettingsDirectoryPath: () => waiting })
		const initialization = (hub as any).watchMcpSettingsFile()
		await hub.dispose()
		release(directory)
		await initialization
		assert.equal((hub as any).settingsWatcher, undefined)
	})

	for (const reconcile of ["updateServerConnections", "updateServerConnectionsRPC"] as const) {
		it(`does not recreate a stdio watcher from queued ${reconcile} work after disposal`, async () => {
			let release!: () => void
			const waiting = new Promise<void>((resolve) => {
				release = resolve
			})
			Object.assign(hub, { connectionUpdates: waiting })
			const setup = sandbox.stub(hub as any, "setupFileWatcher")
			const queued = hub[reconcile]({
				local: { type: "stdio", transportType: undefined, command: "node", args: ["build/index.js"], timeout: 60 },
			})
			await hub.dispose()
			release()
			await queued
			assert.equal(setup.callCount, 0)
			assert.equal(hub.connections.length, 0)
		})
	}

	it("ignores late errors from an obsolete transport", async () =>
		mockFetchForTesting(fakeFetch, async () => {
			await connect()
			const obsolete = hub.connections[0].transport
			await hub.deleteConnection("recovery")
			await connect()
			await obsolete.onerror!(new StreamableHTTPError(401, "late"))
			assert.equal(hub.connections[0].server.status, "connected")
		}))
})
