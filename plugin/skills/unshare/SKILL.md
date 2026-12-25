---
description: Stop sharing this session with your other devices
disable-model-invocation: true
allowed-tools: Bash(bun --no-env-file "--config=${CLAUDE_PLUGIN_ROOT}/bunfig.toml" "${CLAUDE_PLUGIN_ROOT}/mesh.js" unshare *)
---

!`bun --no-env-file "--config=${CLAUDE_PLUGIN_ROOT}/bunfig.toml" "${CLAUDE_PLUGIN_ROOT}/mesh.js" unshare "${CLAUDE_SESSION_ID}"`

Tell the user the result above in one short sentence. Do nothing else.
