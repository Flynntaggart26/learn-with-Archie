# AI Workflow, Floating Chat, and Two-Way Whiteboard Design

## Goal

Improve the existing Archie, Lemmy, Study, whiteboard, roadmap, and planner
flows without replacing their current architecture. The work must preserve
chat history, keep chat usable while drawing, support controlled AI drawing
commands, remove Study spam, normalize topic IDs, naturalize Archie, and hide
the legacy Planner AI Tutor panel.

## Scope

- Add an expandable/minimized floating chat for the AI Teacher screen.
- Preserve AI Teacher chat state when the whiteboard is opened or closed.
- Add a working chat/whiteboard relationship to Study when applicable.
- Extend the existing whiteboard with an AI command layer.
- Parse optional structured drawing commands from Gemini responses.
- Reject/describe blank board sends clearly.
- Remove Study detector remedial question cards.
- Update `socratic_tutor` prompt tone.
- Verify and normalize curriculum topic/subtopic IDs against roadmap state.
- Hide/remove the legacy Planner `AI Tutor Koç` UI and trigger.
- Add focused tests and validate TypeScript, tests, and React build.

## Existing Architecture

The React app owns chat state inside `AiTeacherView` and uses a local
`Whiteboard` component with user strokes. Study owns quiz state and a separate
whiteboard drawer. Detector evaluations are persisted in `studyStore` and
displayed with optional remedial recommendations.

The legacy vanilla app includes an independent `AI Tutor` panel in the
Planner area. It is separate from the React `PlannerView` and must be removed
at markup and initialization level.

## 1. Persistent Floating Chat

For `AiTeacherView`, the existing `messages` state remains mounted and is never
cleared when `showWhiteboard` changes.

A whiteboard-specific floating chat container will be shown only when the
board is open:

- Expanded state: a right/bottom chat panel with current messages and input.
- Mini state: a small button/bar showing "Sohbeti aç".
- A single control toggles between expanded and mini states.
- Closing the board hides the floating chat without clearing messages.
- Reopening the board restores the previous chat history and open/mini mode.

The existing full chat body can remain visible in desktop layouts while the
board is closed. It should not be unmounted or replaced to avoid conversation
loss.

For `StudyView`, the existing quiz interaction is not a chat. It keeps only
score/feedback UI plus the whiteboard. If a board send navigates to
`AiTeacherView`, the exported image becomes a pending image and the existing
AI chat/history behavior continues.

## 2. Vision and Two-Way Drawing

### User to AI

The existing `exportPng` API continues to produce a white-background PNG.
When sending through AI Teacher or Study:

- Attach the current canvas if the board is open and has drawings.
- If the board is effectively blank, return:
  "Tahtada şu an bir çizim görünmüyor."
- Do not send a blank image or allow Gemini to invent board content.
- The 5 MB/1600×1200 export limit remains unchanged.

The `canvas` implementation will gain a testable blank-state check based on
actual user/AI strokes, not CSS background theme.

### AI to Board

Gemini responses may include an optional fenced or structured
`drawingCommands` JSON array. Supported commands:

- `text`: `{ "type":"text","text":"...","x":0-1000,"y":0-1000,"color":"#...","size":10-64 }`
- `line`: `{ "type":"line","from":[x,y],"to":[x,y],"color":"#...","width":1-20 }`
- `arrow`: same coordinates and style as `line`, with an arrow head.
- `rect`: `{ "type":"rect","x":...,"y":...,"width":...,"height":... }`
- `circle`: `{ "type":"circle","x":...,"y":...,"radius":... }`
- `highlight`: similar to line/rect with a semi-transparent fill/stroke.

Coordinates use a normalized 0–1000 square area and are scaled to the actual
canvas dimensions. The parser limits the command count and text length.
Malformed commands are ignored individually; valid commands are applied in
order.

AI commands draw on a separate in-memory AI drawing layer. Existing user
strokes are never erased or rebuilt. The board exposes:

- `applyDrawingCommands`
- `clearAiDrawings`
- `undoAiDrawing`

The API will request structured drawing output only when appropriate. Text
responses remain valid and continue to work with providers that omit drawing
commands.

## 3. Archie Tone

`socratic_tutor` prompt is shortened and explicitly forbids theatrical or
artificial phrasing such as "harikalar yaratacağımız yer" and "dikkatimiz
tahtaya kaydı".

The output is natural Turkish, direct, calm, and concise. It answers the
student's question when necessary and asks one focused guiding question only
when it is useful.

## 4. Study Spam Removal

`StudyView` removes `getRemedialQuestions` and
`RemedialQuestionRecommendations` from post-answer detector feedback.

Study feedback continues to show:

- score
- completed/develop/needed repeat status
- short misconception text

Multi-choice practice recommendations remain available only in the Exam
section.

## 5. Topic ID and Roadmap Alignment

Chat topic selection continues to canonicalize IDs through
`resolveCanonicalTopicId(topicId)`. `getTopicById` and `getParentTopic` resolve
curriculum nodes/subtopics.

Tests cover at least:

- `tyt-turk-ses-bilgisi` resolves to the exact roadmap main node.
- Both Ses Bilgisi subtopic IDs resolve to exact roadmap subnodes.
- Recording detector progress for a subtopic updates `getLatestDetectorScore`
  and `getMasteryDisplayPercent` for that exact node.
- `RoadmapView` derives the status from stored progress rather than a guessed
  chat/quiz key.

## 6. Planner AI Tutor Removal

The legacy `index.html` AI Tutor panel markup and `tutorOpenBtn` trigger are
removed or hidden.

The corresponding vanilla `initTutorPanel`/`addTutorMessage` initialization
and event wiring are removed. React `PlannerView` is not required to gain a
chat card because no matching AI Tutor card exists in the current React
component.

## Error Handling

- Blank board: explicit local UI/API message, no provider call needed.
- Oversized/invalid image: existing `INVALID_BODY` behavior remains.
- Invalid AI drawing JSON: ignore malformed commands and preserve text.
- AI drawing commands cannot remove user strokes.
- Canonical topic IDs: invalid IDs do not silently write progress to a parent
  or unrelated node.

## Testing

- Floating chat state remains mounted and preserves messages while board
  toggles; mini/expanded state transitions are testable.
- Whiteboard applies/closes AI drawing commands without mutating user strokes.
- AI drawing clear/undo removes only AI drawings.
- Blank board detects no strokes and blocks sending.
- Detector Study feedback does not render remedial questions.
- Socratic prompt contains no theatrical phrase and directs a natural answer.
- Ses Bilgisi main/subtopic IDs match roadmap nodes.
- Legacy Planner tutor markup and trigger are absent.
- Text-only and Vision paths remain compatible.

## Validation

- `npm run typecheck`
- focused Node tests
- relevant existing test suites
- `npm run build:react`
- no `git push`
