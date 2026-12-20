import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createServer } from "node:http"
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises"
import path from "node:path"

const workspace = path.resolve("streaming-workspace")
const configDir = path.resolve("streaming-config")
await mkdir(workspace, { recursive: true })
Object.assign(process.env, {
	CLINE_DIR: configDir,
	CLINE_STREAM_IDLE_TIMEOUT_MS: "1000",
	NO_PROXY: "127.0.0.1,localhost",
	no_proxy: "127.0.0.1,localhost",
})
const { ClineAgent } = await import("cline")
const [installedCli] = process.argv.slice(2)
const requests = []
const sockets = new Set()
const errors = []
let phase = "sdk-before-first-chunk"

function bounded(promise, description, ms = 30_000) {
	let timer
	return Promise.race([
		promise,
		new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${description} exceeded ${ms}ms`)), ms) }),
	]).finally(() => clearTimeout(timer))
}

const server = createServer(async (request, response) => {
	try {
		const body = []
		for await (const chunk of request) body.push(chunk)
		if (request.method === "GET" && request.url === "/v1/models") {
			response.setHeader("Content-Type", "application/json")
			response.end(JSON.stringify({ object: "list", data: [{ id: "legacy-stall", object: "model" }] }))
			return
		}
		assert.equal(request.url, "/v1/chat/completions")
		const input = JSON.parse(Buffer.concat(body).toString())
		assert.equal(input.model, "legacy-stall")
		const recorded = { phase, input, closed: false }
		requests.push(recorded)
		response.on("close", () => { recorded.closed = true })
		response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" })
		const chunk = (content, finish_reason = null) => ({
			id: `stall-${requests.length}`, object: "chat.completion.chunk", created: 1, model: "legacy-stall",
			choices: [{ index: 0, delta: content === undefined ? {} : { role: "assistant", content }, finish_reason }],
		})
		if (phase === "sdk-recovery") {
			response.write(`data: ${JSON.stringify(chunk("<attempt_completion>\n<result>Manual recovery completed.</result>\n</attempt_completion>"))}\n\n`)
			response.write(`data: ${JSON.stringify(chunk(undefined, "stop"))}\n\n`)
			response.end("data: [DONE]\n\n")
		} else if (phase.endsWith("after-first-chunk")) {
			response.write(`data: ${JSON.stringify(chunk("Partial response before the provider stalls."))}\n\n`)
		} else {
			response.write(": provider connected without producing a model chunk\n\n")
		}
	} catch (error) {
		errors.push(error)
		if (!response.headersSent) response.writeHead(500)
		response.end(String(error))
	}
})
server.on("connection", (socket) => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)) })
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
const baseUrl = `http://127.0.0.1:${server.address().port}/v1`

async function cli(args) {
	return await new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [installedCli, ...args], {
			cwd: workspace, env: process.env, stdio: ["ignore", "pipe", "pipe"],
		})
		let output = ""
		const timer = setTimeout(() => child.kill("SIGKILL"), 45_000)
		child.stdout.on("data", (chunk) => { output += chunk })
		child.stderr.on("data", (chunk) => { output += chunk })
		child.on("error", (error) => { clearTimeout(timer); reject(error) })
		child.on("close", (code, signal) => { clearTimeout(timer); resolve({ code, signal, output }) })
	})
}

let agent
try {
	const configured = await cli(["auth", "--provider", "openai", "--apikey", "local-fixture-placeholder", "--modelid", "legacy-stall", "--baseurl", baseUrl, "--config", configDir])
	assert.equal(configured.code, 0, configured.output)
	const statePath = path.join(configDir, "data/globalState.json")
	const settings = JSON.parse(await readFile(statePath, "utf8"))
	Object.assign(settings, { telemetrySetting: "disabled", mode: "act", enableCheckpointsSetting: false, nativeToolCallEnabled: false })
	await writeFile(statePath, JSON.stringify(settings))
	process.chdir(workspace)
	agent = new ClineAgent({ clineDir: configDir })
	await bounded(agent.initialize({ protocolVersion: 1, clientCapabilities: {} }), "SDK initialization")
	agent.setPermissionHandler(async () => { throw new Error("Stalled streams must not request tool execution") })
	for (const scenario of ["before-first-chunk", "after-first-chunk"]) {
		phase = `sdk-${scenario}`
		const stalledPhase = phase
		const session = await agent.newSession({ cwd: workspace, mcpServers: [] })
		const messages = []
		agent.emitterForSession(session.sessionId).on("agent_message_chunk", ({ content }) => {
			if (content.type === "text") messages.push(content.text)
		})
		const result = await bounded(agent.prompt({ sessionId: session.sessionId, prompt: [{ type: "text", text: `Exercise idle timeout ${scenario}.` }] }), `SDK idle timeout ${scenario}`)
		assert.equal(result.stopReason, "end_turn", "A paused task must return control to the SDK consumer")
		assert.match(messages.join(""), /model stream made no progress/i, "The SDK consumer must receive the idle-timeout diagnostic")
		assert.equal(requests.filter((request) => request.phase === stalledPhase).length, 1, "Idle timeout must not automatically retry the request")
		const taskDirectory = path.join(configDir, "data/tasks")
		const savedTranscripts = await Promise.all((await readdir(taskDirectory)).map(async (id) =>
			JSON.parse(await readFile(path.join(taskDirectory, id, "ui_messages.json"), "utf8")),
		))
		const saved = savedTranscripts
			.filter((transcript) => transcript[0]?.text === `Exercise idle timeout ${scenario}.`)
			.sort((left, right) => right[0].ts - left[0].ts)[0]
		assert.ok(saved, "A paused task must have a durable transcript")
		const failedRequest = JSON.parse(saved.findLast((message) => message.say === "api_req_started").text)
		assert.equal(failedRequest.cancelReason, "streaming_failed", "Finalization must preserve the terminal request status")
		assert.match(failedRequest.streamingFailedMessage, /model stream made no progress/i)
		console.log(`PASS: installed SDK idle timeout ${scenario} settles without replay`)
		phase = "sdk-recovery"
		const resumed = await bounded(agent.prompt({ sessionId: session.sessionId, prompt: [{ type: "text", text: "The provider is available; resume manually." }] }), "SDK manual recovery")
		assert.equal(resumed.stopReason, "end_turn")
		assert.match(messages.join(""), /Manual recovery completed/)
		assert.ok(JSON.stringify(requests.at(-1).input.messages).includes(`Exercise idle timeout ${scenario}`), "Manual recovery must retain the original task history")
		console.log(`PASS: installed SDK manually resumes ${scenario} with retained history`)
	}
	await bounded(agent.shutdown(), "SDK shutdown")
	agent = undefined
	for (const scenario of ["before-first-chunk", "after-first-chunk"]) {
		phase = `cli-${scenario}`
		const result = await cli(["task", `Exercise idle timeout ${scenario}.`, "--act", "--json", "--cwd", workspace, "--config", configDir, "--timeout", "30"])
		assert.equal(result.signal, null, "The installed CLI must exit without being killed")
		assert.notEqual(result.code, 0, "A stalled CLI request must not report success")
		assert.match(result.output, /model stream made no progress/i)
		assert.equal(requests.filter((request) => request.phase === phase).length, 1, "The CLI must not automatically replay a stalled request")
		console.log(`PASS: installed CLI idle timeout ${scenario} exits with an actionable error`)
	}
	assert.deepEqual(errors, [])
	assert.ok(requests.filter((request) => request.phase !== "sdk-recovery").every((request) => request.closed), "Timed-out provider connections must close")
} catch (error) {
	console.error(`Streaming fixture phase: ${phase}; requests: ${requests.length}`)
	throw error
} finally {
	if (agent) await bounded(agent.shutdown(), "SDK cleanup").catch((error) => console.error(error))
	for (const socket of sockets) socket.destroy()
	await new Promise((resolve) => server.close(resolve))
}

setTimeout(() => {
	throw new Error(`Streaming fixture did not exit after shutdown: ${process.getActiveResourcesInfo().join(", ")}`)
}, 10_000).unref()
