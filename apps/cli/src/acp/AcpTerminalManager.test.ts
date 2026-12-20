import type { AgentSideConnection } from "@agentclientprotocol/sdk"
import { describe, expect, it, vi } from "vitest"
import { AcpTerminalManager } from "./AcpTerminalManager"

describe("ACP terminal output limits", () => {
	it("sends a JSON numeric byte limit to the client", async () => {
		const createTerminal = vi.fn().mockResolvedValue({ id: "terminal-1" })
		const manager = new AcpTerminalManager(
			{ createTerminal } as unknown as AgentSideConnection,
			{ terminal: true },
			() => "session-1",
		)

		await manager.createTerminal({ command: "echo", outputByteLimit: 4096 })

		expect(createTerminal).toHaveBeenCalledWith({ sessionId: "session-1", command: "echo", outputByteLimit: 4096 })
		expect(() => JSON.stringify(createTerminal.mock.calls[0][0])).not.toThrow()
	})

	it.each([-1, 1.5, Number.MAX_SAFE_INTEGER + 1, Number.POSITIVE_INFINITY])(
		"rejects an invalid byte limit %s before creating a terminal",
		async (outputByteLimit) => {
			const createTerminal = vi.fn()
			const manager = new AcpTerminalManager(
				{ createTerminal } as unknown as AgentSideConnection,
				{ terminal: true },
				() => "session-1",
			)

			const result = await manager.createTerminal({ command: "echo", outputByteLimit })

			expect(result).toEqual({ error: "Terminal output byte limit must be a non-negative safe integer" })
			expect(createTerminal).not.toHaveBeenCalled()
		},
	)
})
