import type { ClineMessage } from "@shared/ExtensionMessage"
import { useEffect, useRef, useState } from "react"
import styled from "styled-components"
import { CODE_BLOCK_BG_COLOR } from "@/components/common/CodeBlock"
import { captureAskIdentity, sendAskResponse } from "@/utils/askResponse"

const OptionButton = styled.button<{ isSelected?: boolean; isNotSelectable?: boolean }>`
	padding: 8px 12px;
	background: ${(props) => (props.isSelected ? "var(--vscode-focusBorder)" : CODE_BLOCK_BG_COLOR)};
	color: ${(props) => (props.isSelected ? "white" : "var(--vscode-input-foreground)")};
	border: 1px solid var(--vscode-editorGroup-border);
	border-radius: 2px;
	cursor: ${(props) => (props.isNotSelectable ? "default" : "pointer")};
	text-align: left;
	font-size: 12px;

	${(props) =>
		!props.isNotSelectable &&
		`
		&:hover {
			background: var(--vscode-focusBorder);
			color: white;
		}
	`}
`

export const OptionsButtons = ({
	askMessage,
	options,
	selected,
	isActive,
	inputValue,
}: {
	askMessage?: ClineMessage
	options?: string[]
	selected?: string
	isActive?: boolean
	inputValue?: string
}) => {
	const identity = captureAskIdentity(askMessage)
	const [error, setError] = useState<string>()
	const [sending, setSending] = useState(false)
	const pending = useRef(false)
	useEffect(() => setError(undefined), [identity?.taskId, identity?.askId])
	if (!options?.length) {
		return null
	}

	const hasSelected = selected !== undefined && options.includes(selected)

	return (
		<div
			style={{
				display: "flex",
				flexDirection: "column",
				gap: "8px",
			}}>
			{/* <div style={{ color: "var(--vscode-descriptionForeground)", fontSize: "11px", textTransform: "uppercase" }}>
				SELECT ONE:
			</div> */}
			{options.map((option, index) => (
				<OptionButton
					className="options-button"
					disabled={hasSelected || !isActive || !identity || sending}
					id={`options-button-${index}`}
					isNotSelectable={hasSelected || !isActive || !identity || sending}
					isSelected={option === selected}
					key={index}
					onClick={async () => {
						if (hasSelected || !isActive || !identity || pending.current) {
							return
						}
						pending.current = true
						setSending(true)
						try {
							await sendAskResponse(identity, {
								responseType: "messageResponse",
								text: option + (inputValue ? `: ${inputValue.trim()}` : ""),
								images: [],
							})
							setError(undefined)
						} catch (error) {
							setError((error as Error).message)
						} finally {
							pending.current = false
							setSending(false)
						}
					}}>
					<span className="ph-no-capture">{option}</span>
				</OptionButton>
			))}
			{error && (
				<p className="text-error" role="alert">
					{error}
				</p>
			)}
		</div>
	)
}
