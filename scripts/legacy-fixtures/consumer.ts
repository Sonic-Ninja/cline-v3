import {
	ClineAgent,
	ClineSessionEmitter,
	type AcpSessionState,
	type AcpSessionStatus,
	type ClineAgentOptions,
	type ClineSessionEvents,
	type InitializeRequest,
	type NewSessionRequest,
	type PermissionHandler,
	type PromptRequest,
	type PromptResponse,
} from "@sonic-web-dev/evercline"

const options: ClineAgentOptions = { clineDir: "/isolated/consumer" }
const agent = new ClineAgent(options)
const initialization: InitializeRequest = { protocolVersion: 1, clientCapabilities: {} }
const sessionRequest: NewSessionRequest = { cwd: "/isolated/workspace", mcpServers: [] }
const permission: PermissionHandler = async (request) => {
	const option = request.options.find((candidate) => candidate.kind === "reject_once")
	return option ? { outcome: { outcome: "selected", optionId: option.optionId } } : { outcome: { outcome: "cancelled" } }
}
agent.setPermissionHandler(permission)
const onMessage: ClineSessionEvents["agent_message_chunk"] = (payload) => { void payload.content }
const emitter: ClineSessionEmitter = agent.emitterForSession("consumer-session")
emitter.on("agent_message_chunk", onMessage).off("agent_message_chunk", onMessage)
const readStatus = (state: AcpSessionState): AcpSessionStatus => state.status
void readStatus

// This function is checked, never invoked by the declaration test.
async function consume(): Promise<PromptResponse> {
	await agent.initialize(initialization)
	const session = await agent.newSession(sessionRequest)
	await agent.setSessionMode({ sessionId: session.sessionId, modeId: "act" })
	const request: PromptRequest = { sessionId: session.sessionId, prompt: [{ type: "text", text: "test" }] }
	const response = await agent.prompt(request)
	await agent.cancel({ sessionId: session.sessionId })
	await agent.shutdown()
	return response
}
void consume
