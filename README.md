# Automotive AI Advisor

A standalone TypeScript and SQLite demo of an automotive buying journey. It uses a read-only MCP server to look up evidence and retrieve conversation-specific context. The browser flow includes cited answers and explicit consent before a simulated handoff to a human advisor.

The local demo generates fictional scenarios in code. Its default responder is deterministic, so you can exercise the workflow with just Node.js and a browser. The source tree starts with a separate Git history and contains no original source datasets, recordings, or media.

## Run locally

Use Node.js 22.19 or later and npm.

```sh
npm ci
npm start
```

Open [http://127.0.0.1:8787](http://127.0.0.1:8787) and start a conversation. Ask about a vehicle, inspect the cited evidence, then try both accepting and declining a simulated handoff.

## Verify

```sh
npm run typecheck
npm test
```

## Run with Docker

```sh
docker build -t automotive-ai-advisor .
docker run --rm -p 127.0.0.1:8787:8787 automotive-ai-advisor
```

To keep the container's SQLite state across runs, mount a named volume at `/app/runtime`.

```sh
docker run --rm -p 127.0.0.1:8787:8787 \
  -v automotive-advisor-runtime:/app/runtime \
  automotive-ai-advisor
```

The container listens on port `8787` and uses `/app/runtime/advisor.sqlite` for its database. Run the sample as a local demo. All handoffs are simulated.

## Configuration

| Variable | Purpose | Local default |
| --- | --- | --- |
| `HOST` | Network interface to bind | `127.0.0.1` |
| `PORT` | HTTP port | `8787` |
| `DB_PATH` | SQLite path. Use `:memory:` for a temporary database. | `.runtime/advisor.sqlite` |
| `OPENAI_API_KEY` | Enable the optional hosted responder by supplying a key in the process environment. | Local responder |
| `OPENAI_MODEL` | Model for the hosted responder | `gpt-4o-mini` |

In hosted mode, the demo sends the current message, the fictional scenario's focus, and relevant excerpts from the fictional vehicle guides to OpenAI. Use fictional questions and profiles in either mode.
