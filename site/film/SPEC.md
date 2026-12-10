# PhoneExplorer — "One real session" (115.1 s)

GOAL:    a developer leaves knowing five things PhoneExplorer does, each shown on one real Google Translate session on a Galaxy S24+ (10 Dec 2026): screenshot anything, record into screenshots / Library / Artefact, MCP for agents, debug an installed app, map an installed app's screens.
OUTPUT:  HyperFrames, 1920 x 1080, 30 fps, 115.1 s.
CLOCK:   music.mp3 from its 0 s (111 BPM, 0.5405 s a beat). Bars fall at 1.155 + 2.162 k. Every scene cut sits on a bar:
         7.641 (b3), 20.613 (b9), 42.233 (b19), 57.367 (b26), 83.311 (b38), 100.607 (b46). The track's peak (88.725 s) is the map → tree reveal. Music fades over the last 3 s.
LOOK:    the app's own palette: ground #07080A, ink #EEF1F5, mute #8B93A0, lime #D8FF63 only on the word or tick that matters, red #FF6B6B only on the failure.
         Display: Inter 900, 84-130 px, -4% tracking. Code: JetBrains Mono 500, 26-30 px. Body: Inter 700, 40-48 px.
         Medium: the real product. Mac window footage captured live from PhoneExplorer 0.2.1; phone screenshots, the 36 s phone recording and the UI dump from the session.
3D:      the phone is a physical object (layered CSS 3D rig) that flies, turns and sheds screenshots; screenshot cards fly through depth into the Library grid; the six mapped screens stand in a 3D arc; the two "t" letters turn on their own axis. The Mac window and code panels stay flat.
SHOTS:
  0-7.6     hook: 3D phone flies in with the Translate home; "PhoneExplorer" / "Your phone, on your Mac. Live." / the session line.
  7.6-20.6  1 Screenshot anything: the live Mac window; ⌘S keycap presses; the screen lifts off the phone and files into 2026-12-10 as a 1440 × 3120 PNG.
  20.6-42.2 2 Record: the real recording plays at 2x in the 3D phone; 20 timed shots + 4 keyframes fly out into a grid; 6 distinct screens step forward; the app's Artefacts tab with "Google Translate: screen map".
  42.2-57.4 3 MCP: the agent's real call list types out beside the live window; 25 phone tools + 67 Mac desktop tools; Claude Code, Codex, any MCP client.
  57.4-83.3 4 Debug: the 7-step test, FAIL at step 7; @e11 on the real failure screen; ț U+021B vs ţ U+0163; the fix; "Flow passed in 5520 ms".
  83.3-100.6 5 Map: six screens in a 3D arc with their ids; on the music peak the phone_dump_ui tree: result_cards_list RecyclerView, ComposeView beside classic Views; "UI-level map, not code decompiling."
  100.6-115.1 end: the five verbs, then PhoneExplorer, MIT, github.com/DansiDanutz/PhoneExplorer.
SOUND:   bed at 0.5; whoosh on cuts (two takes rotating); typing under typed code; pops on chips and ticks; riser into the 88.7 s reveal; one hard pop on FAIL and one on PASS.
BANNED:  glow, particles, three cards in a row, text drifting after it lands, tilting the Mac window or code, made-up numbers, the account email (@e4 of the home snapshot) or the device serial on screen.
FACTS (all from real runs; sources in REVIEW.md): 1440 × 3120; 36 s recording; 20 timed shots + 4 keyframes; 6 distinct screens; "Google Translate: screen map"; FAIL 7 waitFor "Bună dimineața" after 8000 ms; @e11 TextView "Bună dimineaţa" id/translated_text; ț U+021B, ţ U+0163; passed in 5520 ms; result_cards_list RecyclerView; practice_overlay_compose_view and overflow_menu_action are ComposeViews; translated_text ×4; 25 phone tools, 67 desktop tools.
