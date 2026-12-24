import { BooleanRequest } from "@shared/proto/cline/common"
import { VSCodeButton } from "@vscode/webview-ui-toolkit/react"
import { memo, useEffect, useState } from "react"
import EverClineLogoWhite from "@/assets/EverClineLogoWhite"
import ApiOptions from "@/components/settings/ApiOptions"
import { useExtensionState } from "@/context/ExtensionStateContext"
import { StateServiceClient } from "@/services/grpc-client"
import { validateApiConfiguration } from "@/utils/validate"

const WelcomeView = memo(() => {
	const { apiConfiguration, mode, setShowWelcome } = useExtensionState()
	const [apiErrorMessage, setApiErrorMessage] = useState<string | undefined>(undefined)

	const disableLetsGoButton = apiErrorMessage != null

	const handleSubmit = async () => {
		try {
			await StateServiceClient.setWelcomeViewCompleted(BooleanRequest.create({ value: true }))
			setShowWelcome(false)
		} catch (error) {
			console.error("Failed to update API configuration or complete welcome view:", error)
		}
	}

	useEffect(() => {
		setApiErrorMessage(validateApiConfiguration(mode, apiConfiguration))
	}, [apiConfiguration, mode])

	return (
		<div className="fixed inset-0 p-0 flex flex-col">
			<div className="h-full px-5 overflow-auto flex flex-col gap-2.5">
				<div className="flex justify-center my-5">
					<EverClineLogoWhite className="size-16" />
				</div>
				<h2 className="text-lg font-semibold text-center">Welcome to EverCline</h2>
				<p>
					EverCline is an autonomous coding agent that can create & edit files, explore complex projects, use a
					browser, and execute terminal commands <i>(with your permission, of course)</i>. It can even use MCP to
					connect new tools and extend its own capabilities.
				</p>

				<p className="text-(--vscode-descriptionForeground)">
					To get started, configure an API provider below. You can change this at any time in settings.
				</p>

				<div className="mt-1.5">
					<ApiOptions currentMode={mode} showModelOptions={false} />
					<VSCodeButton className="mt-3 w-full" disabled={disableLetsGoButton} onClick={handleSubmit}>
						Let's go!
					</VSCodeButton>
				</div>
			</div>
		</div>
	)
})

export default WelcomeView
