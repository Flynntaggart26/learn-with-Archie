# Gemini Provider Migration Design

## Goal

Move the server-side AI router's primary provider from Groq to Google's Gemini
OpenAI-compatible endpoint without changing the existing `callRoutedModel`
interface or the `socratic_tutor`, `feynman_student`, and `detector_eval`
request/response contracts.

## Constraints

- Keep Groq as an optional fallback/provider.
- Keep the existing provider fallback chain and budget guard behavior.
- Use only server-side environment variables for Gemini credentials.
- Do not read or modify `.env.local`.
- Keep the browser-facing API request shape unchanged.
- Preserve detector JSON validation and normalize Gemini JSON text safely.
- Do not push to a remote.

## Recommended Architecture

Add a `gemini` entry to `api/provider-router.js` using the existing OpenAI
compatible request shape:

- Default base URL:
  `https://generativelanguage.googleapis.com/v1beta/openai`
- API key environment variable: `GEMINI_API_KEY`
- Base URL environment variable: `GEMINI_BASE_URL`
- Model environment variable: `GEMINI_MODEL`
- Default model: `gemini-3.5-flash-lite`

The provider entry owns the model and environment variable names. The existing
router continues to build `/chat/completions` requests, attach the Bearer
token, parse `choices[0].message.content`, calculate usage, reserve/settle the
budget, and fall through to the next configured provider.

The default provider order becomes `gemini, groq, deepseek, llmtr`. An explicit
`AI_PROVIDER_ORDER` remains authoritative, so deployments can pin or reorder
providers. In local development, `vite.config.ts` intentionally pins
`AI_PROVIDER_ORDER=gemini` to make the local middleware use Gemini as the
primary provider.

## Environment Loading

`vite.config.ts` loads `.env.local` with Vite's `loadEnv` and copies only the
following Gemini values into `process.env` for the Node server:

- `GEMINI_API_KEY`
- `GEMINI_BASE_URL`
- `GEMINI_MODEL`

The values are not exposed through `VITE_` variables and are not added to the
browser bundle. The local middleware checks `GEMINI_API_KEY`, returns a clear
`NO_API_KEY` error when missing, and logs `provider=gemini`.

`.env.example` receives:

```dotenv
GEMINI_API_KEY=your-gemini-api-key
GEMINI_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai
GEMINI_MODEL=gemini-3.5-flash-lite
```

## Detector Compatibility

`api/debug-thinking.js` keeps the existing detector request and response
contract. Gemini is expected to return OpenAI-compatible
`choices[0].message.content`. The detector parser accepts a plain JSON object
and also safely unwraps a single Markdown code fence when Gemini adds one.
It still rejects malformed JSON, inconsistent score bands, invalid remedial
questions, and non-string misconception values.

The existing `MODE_INSTRUCTIONS.detector_eval` requires a JSON-only response.
The parser fallback is limited to code-fence unwrapping; it does not attempt
to recover arbitrary prose.

## Error and Fallback Behavior

- Missing Gemini key: local middleware reports `NO_API_KEY`.
- Invalid Gemini endpoint/key: provider router uses the existing retryable
  provider error classification and continues to configured fallbacks.
- Empty/invalid response: existing provider error handling remains intact.
- If `AI_PROVIDER_ORDER` is explicitly set, it controls provider order.
- Groq remains available through `GROQ_API_KEY` and `AI_PROVIDER_ORDER`.

## Testing

Focused tests cover:

- Gemini provider configuration and `GEMINI_MODEL` override.
- Default Gemini base URL and custom `GEMINI_BASE_URL`.
- Gemini request shape and OpenAI-compatible response parsing.
- Detector plain JSON and code-fenced JSON parsing.
- Invalid detector JSON remains rejected.
- Existing Archie, Lemmy, detector, provider fallback, and budget tests.

Validation commands:

- `npm run typecheck`
- `npm test`
- `npm run build`

No remote push is performed.
