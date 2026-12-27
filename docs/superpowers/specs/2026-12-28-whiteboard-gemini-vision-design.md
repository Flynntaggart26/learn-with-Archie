# Whiteboard Gemini Vision Design

## Goal

Add Gemini Vision support to the existing interactive whiteboard flow while
preserving text-only AI behavior. Hide the temporary voice-chat control, reuse
the existing whiteboard in both AI Teacher and Study screens, and send the
board image through the existing OpenAI-compatible router.

## Scope

- Hide the microphone/voice-chat button in `AiTeacherView`.
- Keep Chat and Interactive Whiteboard controls available.
- Improve `Whiteboard` with a reusable PNG export API.
- Add optional board-image sending to AI Teacher.
- Add a board-to-AI navigation handoff from Study.
- Accept `imageDataUrl` in `api/debug-thinking.js`.
- Convert the final user message to OpenAI-compatible multimodal content.
- Preserve text-only behavior for requests without an image.
- Add focused tests and run typecheck, tests, and builds.

## Existing UI Flow

`AiTeacherView` already renders `Whiteboard compact` in an embedded drawer.
`StudyView` already renders the same component in a quiz-area drawer. The
component currently stores strokes internally and has no reusable image-export
API.

The AI Teacher request currently sends a plain text `questionText` to
`/api/debug-thinking`. Study has no direct AI chat request.

## Recommended Architecture

### Shared Whiteboard Export API

`Whiteboard.tsx` is extended with a forwarded imperative ref:

```ts
interface WhiteboardHandle {
  exportPng(): Promise<string>;
}
```

The method:

1. Reads the live canvas.
2. Creates an offscreen canvas with a white background.
3. Draws the live canvas over that white background.
4. Scales the output to at most 1600×1200 while preserving aspect ratio.
5. Returns `canvas.toDataURL('image/png')`.
6. Throws a clear error if the data URL exceeds 5 MB.

The existing pen, eraser, color, clear, undo, and keyboard undo behavior remains
unchanged. The export function does not mutate the visible canvas.

### AI Teacher Send Flow

`AiTeacherView` keeps a `whiteboardRef` and an optional `includeWhiteboard`
state.

- The existing microphone button is removed from the input bar.
- A "Tahtayı ekle" control is shown only when the whiteboard is open.
- When enabled, `handleSend` calls `whiteboardRef.current?.exportPng()` before
  sending.
- The generated `imageDataUrl` is included in the request body.
- The user message stores the board image as UI metadata so the chat can
  indicate that a board was attached.
- A dedicated "Tahtayı Gönder" button is also available in the whiteboard
  drawer; it exports and sends the current board immediately.

Text-only cache checks remain valid for requests without an image. Image
requests bypass text-only cached replies because the board image changes
semantic context.

### Study-to-AI Handoff

`StudyView` keeps the existing whiteboard ref. Its "Tahtayı Gönder" button
exports the board and navigates to the AI Teacher view with the image in
navigation state.

The navigation handoff uses the existing application navigation mechanism,
without introducing a new global store. The AI Teacher view consumes the
pending image once, opens the whiteboard context, and presents it as an
attached image. If navigation state is unavailable, the user receives an
explicit error and remains on Study.

The board image is not persisted by this feature.

## Backend Multimodal Flow

`api/debug-thinking.js` accepts an optional `imageDataUrl` field for
`socratic_tutor` and `feynman_student`.

Validation:

- The field must be a PNG data URL:
  `data:image/png;base64,<base64>`
- The raw base64 payload must remain within 5 MB.
- Invalid or oversized values return `INVALID_BODY`.
- Requests without `imageDataUrl` keep their current plain-text flow.

The server passes `imageDataUrl` to `callRoutedModel`. The router already
accepts an arbitrary `messages` array and sends it to Gemini. `callRoutedModel`
is extended minimally so the final user message is converted to:

```json
{
  "role": "user",
  "content": [
    { "type": "text", "text": "..." },
    {
      "type": "image_url",
      "image_url": { "url": "data:image/png;base64,..."}
    }
  ]
}
```

The conversion occurs only when `imageDataUrl` is present. History messages
remain plain text. The system prompt and current role instructions remain
unchanged.

## Role and Security

- Archie receives the board image and follows the existing Sokratic system
  prompt: inspect the drawing, identify one useful next step, and ask a
  guiding question rather than solving it directly.
- Lemmy receives the board image and keeps the existing curious-student
  persona: ask at most one short question about the drawing without lecturing.
- The server validates data URL format and size before provider calls.
- The image is sent only to the configured Gemini provider via the existing
  OpenAI-compatible request shape.
- The browser does not receive a Gemini key.

## Error Handling

- Export failure: show a concise UI error and do not send text-only fallback.
- Oversized or invalid image: backend returns `INVALID_BODY`.
- Provider failure: existing provider error handling and fallback chain remain.
- Missing Gemini key: existing `NO_API_KEY` behavior remains.
- Text-only requests: no additional validation or payload conversion.

## Testing

Focused tests cover:

- Whiteboard PNG export creates a white-background PNG and respects scaling.
- Oversized export is rejected.
- AI Teacher includes `imageDataUrl` only when the board toggle/send action is
  used.
- Study-to-AI navigation carries the exported image.
- Backend accepts valid PNG data URLs and rejects invalid/oversized values.
- Gemini receives the final user message as OpenAI-compatible multimodal
  content.
- Text-only requests still send plain string content.
- Archie/Lemmy role prompts remain unchanged.

Validation commands:

- `npm run typecheck`
- `node --test src/lib/debug-thinking.test.js`
- `npm test`
- `npm run build`
- `npm run build:react`

No remote push is performed.
