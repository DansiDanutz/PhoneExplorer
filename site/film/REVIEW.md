# Review: "One real session" (115.1 s)

Replaces the 12 × 42 = 504 calculator film. Checked with `check --json` (0 errors) and snapshots at every scene's key moment.

## Where every fact comes from
All from the Google Translate session on a Galaxy S24+ (SM-S926B) on 10 Dec 2026, through PhoneExplorer 0.2.1's MCP tools.

| On screen | Source |
| --- | --- |
| Live Mac window, Library and Artefacts tabs | Screen recording of the PhoneExplorer window during a re-run of the session (03:47–03:51). Device serial masked. |
| 1440 × 3120, `PhoneExplorer-2026-12-10-03-47-40-848.png` | `phone_screenshot` in the re-run |
| 36 s recording, 20 timed shots + 4 keyframes | `Recording-2026-12-10_01-35-28.mp4` (36.47 s) and its Library shots 03:35:30–03:36:08 plus 4 keyframes |
| 6 screens, "Google Translate: screen map" | `Artefacts/2026-12-10/artefact.json` (six sections, ids listed there) |
| Agent call list, 17 elements | The session's MCP calls; `phone_snapshot` returns 17 elements on the home screen |
| 7-step test, FAIL at step 7, 3347 ms, 8000 ms, `@e11 TextView "Bună dimineaţa" id/translated_text` | The original failing `phone_run_flow`; the re-run failed the same way at step 7 with the same `@e11` |
| ț U+021B vs ţ U+0163 | The test's expected string vs the app's `translated_text` |
| Flow passed in 5520 ms | The original passing run (the re-run passed in 5494 ms) |
| Pass screen | `PhoneExplorer-2026-12-10-03-35-08-514.png`, saved by that passing run |
| Tree: `result_cards_list` RecyclerView, `practice_overlay_compose_view` and `overflow_menu_action` ComposeViews, `translated_text` ×4 | `phone_dump_ui` on the result screen |
| 25 phone tools, 67 desktop tools | The MCP server's tool list; README |

## Privacy
- The home snapshot's `@e4` carries the signed-in account's email; it is never shown.
- The device serial is masked in all Mac footage (connection panel and status bar).
- Only Google Translate appears on the phone. The Mac footage stops before another window covered PhoneExplorer.
- One frame with a third-party "app has stopped" toast was swapped for a clean capture of the same screen.

## Craft
- Cuts on the bar lines of the 111 BPM bed (1.155 + 2.162 k); the music's peak (88.7 s) is the map → `phone_dump_ui` tree reveal, under a riser.
- 3D: the phone is a layered object that flies in, sheds its screenshots into a depth grid, and turns; the six mapped screens stand in an arc; the two letters spin on their axis. The Mac window and code stay flat.
- Sound effects placed by measured peak (`hyperframes audio`), whoosh takes alternate on cuts.

## Accepted warnings
- Small mono labels (ids, captions) sit under the 28 px phone floor; the film is for desktop and YouTube.
- The test output and the UI tree are on screen less than a full read of every line; the line that matters is highlighted.
- Sound was measured, not heard.
