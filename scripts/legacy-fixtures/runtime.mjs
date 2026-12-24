import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createServer } from "node:http"
import { readFile, writeFile } from "node:fs/promises"
import path from "node:path"

const workspace = path.resolve("workspace")
const configDir = path.resolve("cline-config")
process.env.EVERCLINE_DIR = configDir
process.env.NO_PROXY = "127.0.0.1,localhost"
process.env.no_proxy = "127.0.0.1,localhost"
const originalConsoleLog = console.log
const { ClineAgent } = await import("@sonic-web-dev/evercline")
assert.equal(console.log, originalConsoleLog, "Importing the installed SDK must preserve the consumer's console.log")
console.log("PASS: installed SDK import preserves the consumer's console.log")

const [installedCli, expectedVersion] = process.argv.slice(2)
const marker = "legacy harness package verification"
let phase = "sdk-write"
let phaseCalls = 0
let permissionCount = 0
let cancelRequestSeen
const cancellationStarted = new Promise((resolve) => { cancelRequestSeen = resolve })
let cliCancelRequestSeen
const cliCancellationStarted = new Promise((resolve) => { cliCancelRequestSeen = resolve })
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
		if (phase === "cli-terminal-failure") {
			response.writeHead(401, { "Content-Type": "application/json" })
			response.end(JSON.stringify({ error: { message: "Fixture authentication failure", type: "invalid_request_error", code: "invalid_api_key" } }))
			return
		}
		response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" })
		if (phase === "sdk-cancel" || phase === "cli-cancel") {
			response.write(": waiting for client cancellation\n\n")
			if (phase === "sdk-cancel") cancelRequestSeen()
			else cliCancelRequestSeen()
			return
		}
		let content = `<attempt_completion>\n<result>${marker}: ${phase} completed.</result>\n</attempt_completion>`
		if (phase === "sdk-write" && phaseCalls === 1) {
			content = `<write_to_file>\n<path>legacy-smoke.txt</path>\n<content>${marker}</content>\n</write_to_file>`
		} else if (phase === "cli-tool-recovery" && phaseCalls === 1) {
			content = "<read_file>\n<path></path>\n</read_file>"
		} else if (phase === "cli-tool-recovery" && phaseCalls === 2) {
			assert.match(JSON.stringify(input.messages), /required parameter|missing.*path/i, "The correction request must contain the real tool failure")
			content = "<read_file>\n<path>legacy-smoke.txt</path>\n</read_file>"
		} else if (phase === "cli-tool-recovery" && phaseCalls === 3) {
			assert.match(JSON.stringify(input.messages), /legacy harness package verification/, "The real read result must reach the model")
		}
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

async function cli(args, { expectedExitCode = 0, expectedSignal, interruptWhen } = {}) {
	return await new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [installedCli, ...args], {
			cwd: workspace,
			env: { ...process.env, EVERCLINE_DIR: configDir, NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost" },
			stdio: ["ignore", "pipe", "pipe"],
		})
		let output = ""
		const timer = setTimeout(() => child.kill("SIGKILL"), 45_000)
		if (interruptWhen) interruptWhen.then(() => child.kill("SIGINT"))
		child.stdout.on("data", (chunk) => { output += chunk })
		child.stderr.on("data", (chunk) => { output += chunk })
		child.on("error", (error) => { clearTimeout(timer); reject(error) })
		child.on("close", (code, signal) => {
			clearTimeout(timer)
			if (expectedSignal !== undefined && signal === expectedSignal) return resolve(output)
			code === expectedExitCode ? resolve(output) : reject(new Error(`CLI exited ${signal ?? code}, expected ${expectedExitCode}: ${output}`))
		})
	})
}

function jsonEvents(output) {
	return output.split("\n").flatMap((line) => {
		try { return [JSON.parse(line)] } catch { return [] }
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
	assert.equal(initialized.agentCapabilities.loadSession, false, "Persistent CLI resume must not change SDK session-loading capability")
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
	console.log("PASS: installed CLI runs a headless task through the same local model protocol")

	phase = "cli-tool-recovery"
	phaseCalls = 0
	const recovery = await cli(["task", "Read legacy-smoke.txt, correcting any tool errors, then complete.", "--act", "--yolo", "--json", "--cwd", workspace, "--config", configDir, "--timeout", "30"])
	const recoveryEvents = jsonEvents(recovery)
	assert.ok(recoveryEvents.some((event) => event.say === "error"), "The installed CLI must encounter a real tool error")
	assert.ok(recoveryEvents.some((event) => event.ask === "completion_result"), "The installed CLI must wait for final completion")
	assert.equal(phaseCalls, 3, "The agent must correct its failed call and finish")
	console.log("PASS: installed CLI survives a recoverable tool error, executes the corrected tool, and completes")

	const taskId = jsonEvents(headless).find((event) => event.type === "task_started")?.taskId
	assert.ok(taskId, "Headless output must identify the saved task")
	const historyPath = path.join(configDir, "data/tasks", taskId, "ui_messages.json")
	const history = JSON.parse(await readFile(historyPath, "utf8"))
	assert.ok(history.some((message) => message.ask === "completion_result"), "The final completion ask must be persisted before CLI exit")
	const historicalTs = history[0].ts + 1
	history.splice(1, 0,
		{ ts: historicalTs, type: "ask", ask: "api_req_failed", text: "fixture historical API failure" },
		{ ts: historicalTs + 1, type: "say", say: "error", text: "fixture historical tool error" },
	)
	await writeFile(historyPath, JSON.stringify(history))
	phase = "cli-resume"
	phaseCalls = 0
	const resumed = await cli(["task", "Continue this saved task and produce a new completion.", "--taskId", taskId, "--act", "--json", "--cwd", workspace, "--config", configDir, "--timeout", "30"])
	const resumedEvents = jsonEvents(resumed)
	assert.ok(resumedEvents.some((event) => event.ask === "api_req_failed" && event.text === "fixture historical API failure"), "Saved API failure must be replayed")
	assert.ok(resumedEvents.some((event) => event.say === "error" && event.text === "fixture historical tool error"), "Saved tool failure must be replayed")
	assert.ok(resumedEvents.some((event) => event.say === "completion_result" && event.text.includes("cli-resume completed")), "Only a new completion may finish the resumed run")
	assert.equal(phaseCalls, 1, "Resuming history must invoke the healthy provider")
	console.log("PASS: installed CLI resumes a saved task past historical API/tool failures and old completion events")

	phase = "cli-terminal-failure"
	phaseCalls = 0
	const failed = await cli(["task", "Fail if provider authentication fails.", "--act", "--json", "--cwd", workspace, "--config", configDir, "--timeout", "30"], { expectedExitCode: 1 })
	const failedEvents = jsonEvents(failed)
	assert.ok(failedEvents.some((event) => event.ask === "api_req_failed"), "A current terminal API failure must reach the CLI")
	assert.ok(failedEvents.some((event) => event.type === "error"), "A current failure must produce structured failure output")
	assert.ok(!failedEvents.some((event) => event.ask === "completion_result"), "An API failure must never be reported as successful completion")
	console.log("PASS: installed CLI reports a current terminal provider failure with exit code 1")

	phase = "cli-cancel"
	phaseCalls = 0
	// On Windows, Node's child.kill("SIGINT") cannot deliver a catchable signal:
	// it force-terminates the child (close reports signal SIGINT, no exit code),
	// so the CLI's graceful 130 path is unobservable from this harness. Assert
	// the platform-observable contract instead: the interrupted run terminates
	// via the harness signal and never reports completion.
	const win32Interrupt = process.platform === "win32"
	const interrupted = await cli(
		["task", "Wait until interrupted.", "--act", "--json", "--cwd", workspace, "--config", configDir, "--timeout", "30"],
		{ expectedExitCode: 130, expectedSignal: win32Interrupt ? "SIGINT" : undefined, interruptWhen: cliCancellationStarted },
	)
	if (!win32Interrupt) assert.match(interrupted, /SIGINT received/)
	assert.ok(!jsonEvents(interrupted).some((event) => event.ask === "completion_result"))
	console.log(
		win32Interrupt
			? "PASS: installed headless CLI cancellation terminates without reporting completion (win32: forced SIGINT termination; graceful exit 130 verified on POSIX)"
			: "PASS: installed headless CLI cancellation exits 130 without reporting completion",
	)
	assert.deepEqual(serverErrors, [], "All model requests must match the local fixture protocol")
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
