import assert from "node:assert/strict"
import { describe, it } from "mocha"
import { contributes, name, publisher } from "../../package.json"
import { ExtensionRegistryInfo } from "../registry"

describe("legacy extension contribution identity", () => {
	it("binds every contributed command to the runtime registry", () => {
		const commands = new Set(Object.values(ExtensionRegistryInfo.commands))
		for (const contribution of contributes.commands) {
			assert.ok(commands.has(contribution.command), `Unregistered contribution: ${contribution.command}`)
			assert.ok(contribution.command.startsWith(`${name}.`), `Upstream command collision: ${contribution.command}`)
		}
		for (const menu of Object.values(contributes.menus)) {
			for (const item of menu) assert.ok(commands.has(item.command), `Menu has no runtime command: ${item.command}`)
		}
	})

	it("uses the runtime sidebar and container IDs in the manifest", () => {
		const container = `${name}-ActivityBar`
		assert.ok(contributes.viewsContainers.activitybar.some((view) => view.id === container))
		const views = contributes.views as Record<string, { id: string }[]>
		assert.ok(views[container]?.some((view) => view.id === ExtensionRegistryInfo.views.Sidebar))
		for (const menu of contributes.menus["view/title"]) {
			assert.equal(menu.when, `view == ${ExtensionRegistryInfo.views.Sidebar}`)
		}
	})

	it("keeps auxiliary editor contributions inside the fork identity", () => {
		assert.equal(ExtensionRegistryInfo.id, `${publisher}.${name}`)
		assert.ok(Object.hasOwn(contributes.icons, ExtensionRegistryInfo.icon))
		for (const menu of contributes.menus["comments/commentThread/context"]) {
			assert.equal(menu.when, `commentController == ${ExtensionRegistryInfo.commentController}`)
		}
		for (const menu of contributes.menus["scm/title"]) {
			assert.ok(menu.when.includes(ExtensionRegistryInfo.contexts.IsGeneratingCommit))
		}
	})
})
