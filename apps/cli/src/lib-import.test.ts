import { describe, expect, it } from "vitest"

describe("library import side effects", () => {
	// Vite transforms the full shared legacy source graph on a cold import. This
	// verifies import side effects, not a production startup-latency budget.
	it("importing library exports must not mutate console.log", async () => {
		const originalConsoleLog = console.log
		await import("./exports")
		expect(console.log).toBe(originalConsoleLog)
	}, 120000)
})
