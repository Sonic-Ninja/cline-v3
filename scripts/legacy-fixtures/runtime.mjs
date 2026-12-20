import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createServer } from "node:http"
import { readFile, writeFile } from "node:fs/promises"
import path from "node:path"

const workspace = path.resolve("workspace")
const configDir = path.resolve("cline-config")
process.env.CLINE_DIR = configDir
process.env.NO_PROXY = "127.0.0.1,localhost"
process.env.no_proxy = "127.0.0.1,localhost"
const { ClineAgent } = await import("cline")

const [installedCli, expectedVersion] = process.argv.slice(2)
const marker = "legacy harness package verification"
let phase = "sdk-write"
let phaseCalls = 0
let permissionCount = 0
let cancelRequestSeen
const cancellationStarted = new Promise((resolve) => { cancelRequestSeen = resolve })
const requests = []
const serverErrors = []
const sockets = new Set()

function timeout(promise, description, ms = 30_000) {
	let timer
	return Promise.race([
		promise,
		new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${description} timed out after ${ms}ms`)), ms) }),
	]).finally(() => clearTimeout(timer))
}

const server = createServer(async (request, response) => {
	try {
		const body = []
		for await (const chunk of request) body.push(chunk)
		if (request.method === "GET" && request.url === "/v1/models") {
			response.setHeader("Content-Type", "application/json")
			response.end(JSON.stringify({ object: "list", data: [{ id: "legacy-smoke", object: "model" }] }))
			return
		}
		assert.equal(request.url, "/v1/chat/completions")
		assert.equal(request.method, "POST")
		const input = JSON.parse(Buffer.concat(body).toString())
		assert.equal(input.model, "legacy-smoke")
		assert.ok(Array.isArray(input.messages) && input.messages.length >= 2)
		requests.push({ phase, input })
		phaseCalls += 1
		response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" })
		if (phase === "sdk-cancel") {
			response.write(": waiting for client cancellation\n\n")
			cancelRequestSeen()
			return
		}
		const content = phase === "sdk-write" && phaseCalls === 1
			? `<write_to_file>\n<path>legacy-smoke.txt</path>\n<content>${marker}</content>\n</write_to_file>`
			: `<attempt_completion>\n<result>${marker}: ${phase} completed.</result>\n</attempt_completion>`
		const chunk = (delta, finish_reason = null) => ({ id: `legacy-${requests.length}`, object: "chat.completion.chunk", created: 1, model: "legacy-smoke", choices: [{ index: 0, delta, finish_reason }] })
		response.write(`data: ${JSON.stringify(chunk({ role: "assistant", content }))}\n\n`)
		response.write(`data: ${JSON.stringify(chunk({}, "stop"))}\n\n`)
		response.end("data: [DONE]\n\n")
	} catch (error) {
		serverErrors.push(error)
		response.writeHead(500)
		response.end(String(error))
	}
})
server.on("connection", (socket) => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)) })
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
const baseUrl = `http://127.0.0.1:${server.address().port}/v1`

async function cli(args) {
	return await new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [installedCli, ...args], {
			cwd: workspace,
			env: { ...process.env, CLINE_DIR: configDir, NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost" },
			stdio: ["ignore", "pipe", "pipe"],
		})
		let output = ""
		const timer = setTimeout(() => child.kill("SIGKILL"), 45_000)
		child.stdout.on("data", (chunk) => { output += chunk })
		child.stderr.on("data", (chunk) => { output += chunk })
		child.on("error", (error) => { clearTimeout(timer); reject(error) })
		child.on("close", (code, signal) => {
			clearTimeout(timer)
			code === 0 ? resolve(output) : reject(new Error(`CLI failed (${signal ?? code}): ${output}`))
		})
	})
}

let agent
try {
	await cli(["auth", "--provider", "openai", "--apikey", "local-fixture-placeholder", "--modelid", "legacy-smoke", "--baseurl", baseUrl, "--config", configDir])
	const statePath = path.join(configDir, "data/globalState.json")
	const settings = JSON.parse(await readFile(statePath, "utf8"))
	Object.assign(settings, { telemetrySetting: "disabled", mode: "act", enableCheckpointsSetting: false, nativeToolCallEnabled: false })
	await writeFile(statePath, JSON.stringify(settings))
	console.log("PASS: installed CLI configures an isolated local provider")
	process.env.NO_PROXY = "127.0.0.1,localhost"
	process.env.no_proxy = "127.0.0.1,localhost"
	process.chdir(workspace)
	agent = new ClineAgent({ clineDir: configDir })
	const initialized = await timeout(agent.initialize({ protocolVersion: 1, clientCapabilities: {} }), "SDK initialization")
	assert.equal(initialized.agentInfo.version, expectedVersion)
	assert.equal(initialized.protocolVersion, 1)
	agent.setPermissionHandler(async (request) => {
		permissionCount += 1
		const allow = request.options.find((option) => option.kind === "allow_once")
		assert.ok(allow, "File write must provide an explicit one-time approval option")
		return { outcome: { outcome: "selected", optionId: allow.optionId } }
	})
	const session = await timeout(agent.newSession({ cwd: workspace, mcpServers: [] }), "SDK session creation")
	const messages = []
	agent.emitterForSession(session.sessionId).on("agent_message_chunk", ({ content }) => {
		if (content.type === "text") messages.push(content.text)
	})
	await agent.setSessionMode({ sessionId: session.sessionId, modeId: "plan" })
	assert.equal(agent.sessions.get(session.sessionId).mode, "plan")
	await agent.setSessionMode({ sessionId: session.sessionId, modeId: "act" })
	assert.equal(agent.sessions.get(session.sessionId).mode, "act")
	const result = await timeout(agent.prompt({ sessionId: session.sessionId, prompt: [{ type: "text", text: `Write ${marker} to legacy-smoke.txt, then complete the task.` }] }), "SDK tool execution", 60_000)
	assert.equal(result.stopReason, "end_turn")
	assert.equal((await readFile(path.join(workspace, "legacy-smoke.txt"), "utf8")).trim(), marker)
	assert.ok(permissionCount > 0, "The SDK must request permission before writing a file")
	assert.match(messages.join(""), /legacy harness package verification/, "SDK consumers must receive the completion message")
	assert.ok(requests.filter((request) => request.phase === "sdk-write").length >= 2, "The real agent loop must return tool output to the model")
	console.log("PASS: SDK uses the legacy tool loop, requests permission, writes a file, and completes")
	phase = "sdk-continue"
	phaseCalls = 0
	const continued = await timeout(agent.prompt({ sessionId: session.sessionId, prompt: [{ type: "text", text: "Confirm the task is complete." }] }), "SDK continuation")
	assert.equal(continued.stopReason, "end_turn")
	assert.ok(requests.some((request) => request.phase === "sdk-continue"), "Continuing a session must reach the real agent loop")
	console.log("PASS: SDK continues an existing session")

	phase = "sdk-cancel"
	phaseCalls = 0
	const cancelSession = await agent.newSession({ cwd: workspace, mcpServers: [] })
	const pending = agent.prompt({ sessionId: cancelSession.sessionId, prompt: [{ type: "text", text: "Wait for a response until cancelled." }] })
	await timeout(cancellationStarted, "pending model stream")
	await timeout(agent.cancel({ sessionId: cancelSession.sessionId }), "SDK cancellation")
	const cancelled = await timeout(pending, "cancelled prompt settlement", 10_000)
	assert.equal(cancelled.stopReason, "cancelled")
	console.log("PASS: SDK cancellation settles an active prompt")
	await timeout(agent.shutdown(), "SDK shutdown")
	assert.equal(agent.sessions.size, 0)
	agent = undefined
	console.log("PASS: SDK shutdown clears all sessions")

	phase = "cli-headless"
	phaseCalls = 0
	const headless = await cli(["task", "Complete this local package smoke test.", "--act", "--json", "--cwd", workspace, "--config", configDir, "--timeout", "30"])
	assert.match(headless, /legacy harness package verification/)
	assert.ok(requests.some((request) => request.phase === "cli-headless"))
	assert.deepEqual(serverErrors, [], "All model requests must match the local fixture protocol")
	console.log("PASS: installed CLI runs a headless task through the same local model protocol")
} catch (error) {
	console.error(`Runtime phase: ${phase}; model requests: ${requests.length}`)
	for (const serverError of serverErrors) console.error(serverError)
	throw error
} finally {
	if (agent) await timeout(agent.shutdown(), "SDK cleanup").catch((error) => console.error(error))
	for (const socket of sockets) socket.destroy()
	await new Promise((resolve) => server.close(resolve))
}

// This unreferenced watchdog cannot keep a clean process alive. If SDK cleanup
// leaves watchers or polling loops behind, fail with useful resource details.
setTimeout(() => {
	throw new Error(`SDK runtime did not exit after shutdown; active resources: ${process.getActiveResourcesInfo().join(", ")}`)
}, 10_000).unref()
