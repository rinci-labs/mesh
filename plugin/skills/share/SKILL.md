---
description: Share this session with your other devices, so that agents there can read and continue it
disable-model-invocation: true
allowed-tools: Bash(bun --no-env-file "--config=${CLAUDE_PLUGIN_ROOT}/bunfig.toml" "${CLAUDE_PLUGIN_ROOT}/mesh.js" share *)
---

!`bun --no-env-file "--config=${CLAUDE_PLUGIN_ROOT}/bunfig.toml" "${CLAUDE_PLUGIN_ROOT}/mesh.js" share "${CLAUDE_SESSION_ID}"`

Tell the user the result above in one short sentence. Do nothing else.
