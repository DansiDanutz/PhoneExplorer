# Review: "A phone your agent can read" (109 s)

Checked with `check --json` (0 errors; one info-level warning about the flow clip's local start, which is intended) and `snapshot --review` (16 beats, 7 seams).

## What holds
- One worked example from start to finish: the 12 × 42 = 504 calculator test, every number from a real run (snapshot refs and ids, step durations, 24.7 s total, the 5012 ms failure, the real failure screenshot).
- Each scene makes one claim and shows it: pixels and a wrong guess, named elements, tap by name, whole flow, evidence on failure, live view plus clients, end card.
- Cuts sit on bar lines of the 111 BPM bed. The music peak lands on the payoff (92.03 s). Effects are placed by measured peak offset, one frame after their picture.
- The snapshot → tap seam carries the phone and the @e12 tag across, so the cut reads as the next step.

## Fixed during review
- Frame 0 was empty: the request card and phone now sit on screen at 0 s. The typing moves to the agent's reply.
- Two dead stretches (26–32 s, 58–62 s): attention narrows to @e12, and the flow screen pushes in slowly.
- The reveal subtitle orphaned "read.": broken by hand.
- The verdict label touched the phone bezel: moved 50 px left.
- The highlight row behind @e4 was hidden by z-index: the row now isolates.

## Second pass (capture scene, app palette)
- Added a 12.97 s capture scene (six bars, so every later cut stays on a bar). The music now enters earlier so its peak still lands on the payoff impact (92.03 s).
- All product scenes and the end card moved to the app's own tokens: lime #d8ff63 on #07080a.
- The Library and Artefacts grabs are cropped to the right half of the window so the tabs read at film size. The serial is masked.
- The mix measures −14.8 LUFS integrated with a −1.2 dBTP peak after a two-pass loudness normalize.

## Accepted
- Short black frames at the hook → reveal cut (the 3D phone flies in from depth) and before the end words (about 0.6 s, under a whoosh).
- Sound was measured, not heard: the levels come from the render's loudness numbers, not listening.
