# EverCline VS Code extension

The EverCline extension (`sonic-web-dev.evercline`), the canonical home of the shared v3 task/controller core used by the extension, CLI, and SDK. Maintained in [Sonic-Web-Dev/evercline](https://github.com/Sonic-Web-Dev/evercline).

Build and package from the repository root:

```sh
npm run setup
npm run package:extension   # produces artifacts/evercline-<version>.vsix
```

Install the VSIX via **Extensions → Install from VSIX**. See the repository [README](../../README.md) for independence guarantees, data locations (`~/.evercline`, `Documents/EverCline`), and migration from official Cline, and [CONTRIBUTING](../../CONTRIBUTING.md) for development workflow.

`README.marketplace.md` is the retained upstream marketplace README for provenance; EverCline is not published to the marketplace under the upstream identity.
