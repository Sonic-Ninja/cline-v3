import { SVGProps } from "react"
import type { Environment } from "../../../src/shared/config-types"
import { getEnvironmentColor } from "../utils/environmentColors"

/**
 * EverClineLogoVariable component renders the EverCline logo with automatic theme adaptation
 * and environment-based color indicators.
 *
 * This component uses VS Code theme variables for the stroke color, with environment-specific colors:
 * - Local: yellow/orange (development/experimental)
 * - Staging: blue (stable testing)
 * - Production: gray/white (default icon color)
 *
 * @param {SVGProps<SVGSVGElement> & { environment?: Environment }} props - Standard SVG props plus optional environment
 * @returns {JSX.Element} SVG EverCline logo that adapts to VS Code themes and environment
 */
const EverClineLogoVariable = (props: SVGProps<SVGSVGElement> & { environment?: Environment }) => {
	const { environment, ...svgProps } = props

	// Determine stroke color based on environment
	const strokeColor = environment ? getEnvironmentColor(environment) : "var(--vscode-icon-foreground)"

	return (
		<svg
			fill="none"
			height="24"
			stroke={strokeColor}
			strokeLinecap="round"
			strokeLinejoin="round"
			strokeWidth="1.65"
			viewBox="0 0 24 24"
			width="24"
			xmlns="http://www.w3.org/2000/svg"
			{...svgProps}>
			<title>EverCline</title>
			<path d="M6.1 16.2C8.7 14.2 9.7 9.7 11.1 7.4C12.2 5.7 14 4.2 16.1 4.2C18 4.2 19.4 5.2 20.2 6.7l2.2.7-1.8.95q-.8.45-.9 1.65C19.65 16.8 15.3 20.5 10.7 20q-2-.1-3.4-1.3" />
			<path d="M2 17.7h2.3M11.7 11.3l2.7 2-2.7 2M17 7.4h.01" />
		</svg>
	)
}

export default EverClineLogoVariable
