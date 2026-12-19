---
tags:
  - ai/llm
  - ai/local
  - dev/typescript
---
# Calling a local model from TypeScript

Ollama runs language models on my own machine. The `ollama` npm package gives a
small client: create it with the host, then call `chat()` or `generate()`.
Node runs the .ts file directly, so there is no build step.
