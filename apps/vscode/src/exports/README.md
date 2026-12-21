# Cline API

The Cline extension exposes an API for other extensions. To use it:

1. Copy `src/exports/cline.d.ts` to your extension's source directory.
2. Include `cline.d.ts` in your extension's compilation.
3. Get access to the API:

    ```ts
    import type { ClineAPI } from "./cline"

    const clineExtension = vscode.extensions.getExtension<ClineAPI>("sonic-ninja.cline-legacy")
    if (!clineExtension?.isActive) {
        throw new Error("Cline extension is not activated")
    }

    const cline = clineExtension.exports
    if (!cline) {
        throw new Error("Cline API is not available")
    }
    ```

To start a new task, provide an initial message and optional images:

```ts
await cline.startNewTask("Use this design language", ["data:image/webp;base64,..."])
```

Responses to an existing question require its captured task and ask identity. Capture the identity when presenting the question, before awaiting a user decision, and send exactly one response with that identity. This example responds to the question already displayed in Cline:

```ts
async function respondToDisplayedQuestion(cline: ClineAPI): Promise<void> {
    const identity = cline.getPendingAskIdentity()
    if (!identity) {
        throw new Error("Cline has no pending question to answer")
    }

    const choice = await vscode.window.showQuickPick(["Approve", "Reject", "Send feedback"], {
        placeHolder: "Respond to the question currently displayed in Cline",
    })

    switch (choice) {
        case "Approve":
            await cline.pressPrimaryButton(identity)
            break
        case "Reject":
            await cline.pressSecondaryButton(identity)
            break
        case "Send feedback": {
            const message = await vscode.window.showInputBox({ prompt: "Feedback for the displayed question" })
            if (message !== undefined) {
                await cline.sendMessage(message, [], identity)
            }
            break
        }
        // Dismissing the picker sends no response.
    }
}
```

Missing, stale, or already-used identities are rejected. If the task or question changes while the user is deciding, handle the rejected promise by showing the current question and obtaining a new decision. Do not acquire a newer identity and retry an earlier approval or message.

To activate Cline before your extension, add it to `extensionDependencies` in your `package.json`:

```json
"extensionDependencies": [
    "sonic-ninja.cline-legacy"
]
```

Refer to `cline.d.ts` for the method signatures.
