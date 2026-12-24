# EverCline local dev build & install
#
# Usage:
#   make deps         # one-time: install extension + webview deps
#   make build-dev    # build production VSIX into releases/dev/
#   make install-dev  # build + install into local VS Code (then Reload Window)
#   make reinstall    # uninstall extension, then install latest dev build
#   make clean-dev    # remove releases/dev artifacts
#
# Dev builds are written to releases/dev/ (gitignored) as:
#   evercline-dev-<version>-<timestamp>.vsix   (unique per build)
#   evercline-dev-latest.vsix                  (stable name for easy reload)

SHELL := /bin/bash
.DEFAULT_GOAL := build-dev

EXT_DIR     := apps/vscode
DEV_DIR     := releases/dev
EXT_ID      := sonic-web-dev.evercline
LATEST_VSIX := $(DEV_DIR)/evercline-dev-latest.vsix

# This repo requires Node 22 (.tool-versions). Source nvm in every recipe so
# the Makefile works regardless of the invoking shell's default node.
NVM := export NVM_DIR="$$HOME/.nvm" && . "$$NVM_DIR/nvm.sh" && nvm use 22 >/dev/null

.PHONY: deps build-dev install-dev reinstall clean-dev

deps:
	$(NVM) && cd $(EXT_DIR) && npm run install:all

build-dev:
	@mkdir -p $(DEV_DIR)
	$(NVM) && cd $(EXT_DIR) && npm run package
	$(NVM) && cd $(EXT_DIR) && \
		VERSION=$$(node -p "require('./package.json').version") && \
		TS=$$(date +%Y%m%d-%H%M%S) && \
		OUT="../../$(DEV_DIR)/evercline-dev-$$VERSION-$$TS.vsix" && \
		npx @vscode/vsce package --no-dependencies -o "$$OUT" && \
		cp -f "$$OUT" "../../$(LATEST_VSIX)" && \
		echo "" && echo "Built: $$OUT" && echo "Latest: $(LATEST_VSIX)"

install-dev: build-dev
	code --install-extension "$(LATEST_VSIX)" --force
	@echo ""
	@echo "Installed $(EXT_ID) from $(LATEST_VSIX)."
	@echo "In VS Code: Cmd+Shift+P -> 'Developer: Reload Window' to pick up the new build."

reinstall:
	@test -f "$(LATEST_VSIX)" || { echo "No dev build found at $(LATEST_VSIX). Run 'make build-dev' first."; exit 1; }
	-code --uninstall-extension $(EXT_ID)
	code --install-extension "$(LATEST_VSIX)" --force
	@echo ""
	@echo "Reinstalled $(EXT_ID) from $(LATEST_VSIX)."
	@echo "In VS Code: Cmd+Shift+P -> 'Developer: Reload Window'."

clean-dev:
	rm -f $(DEV_DIR)/*.vsix
	@echo "Removed dev VSIX builds from $(DEV_DIR)/."
