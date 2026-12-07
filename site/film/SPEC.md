# PhoneExplorer — "A phone your agent can read" (109 s)

GOAL:    a developer leaves knowing their AI agent can test apps on a real phone with PhoneExplorer: read the screen as named elements, tap by name, run a whole test, and get evidence when it fails.
OUTPUT:  HyperFrames, 1920 x 1080, 30 fps
TIME:    108.97 s x 30 = 3269 frames. Music 111 BPM (16.2 frames a beat, a bar = 2.16 s). Music enters at its 3.22 s point so its peak lands at 92.03 s (the payoff). Every cut sits on a bar line.
LOOK:    two worlds. Hook: light desk #ECEDEA, ink #101214. Product: the app's own palette (src/renderer/src/styles/tokens.css): ground #07080A, ink #EEF1F5, accent lime #D8FF63 only on the one word or tick that matters, red #FF6B6B only on the failure.
         Display: Inter 900, 84-120 px, -3.5% tracking. Code: JetBrains Mono 500, 28-30 px. Body lines: Inter 700, 40-48 px.
         Medium: the real product (screenshots, the real snapshot text, a real recorded flow at 2x). Product UI is never tilted; only the hero phone in the reveal turns in 3D.
OBJECTS: a chat request card; the phone screen (the real calculator); ref tags pinned on real buttons at the snapshot's own coordinates; a flow checklist; a failure card with the real error text; the Mac window with the live mirror.
MOTION:  enter expo.out 0.6-0.9 s; move power3.inOut; exit power2.in 0.3 s; text reveals by clip-path wipe, not fade-and-slide. One hero move per shot.
SHOTS:
  0-9      hook: request typed in a chat card; the agent's only view is a screenshot; a crosshair guesses tap(412, 1830) and misses. Lines: "All your agent gets is pixels" / "So it guesses". Typing tick; whoosh at 9.0.
  9-17.6   reveal: the 3D phone flies in; "PhoneExplorer" / "gives your agent a phone it can read". Whoosh at 17.6.
  17.6-32  snapshot: real phone_snapshot lines type out; ref tags land on the buttons. "It reads the screen as named elements". Typing tick, pops on tags.
  32-43    tap: phone_tap_on("×"); ring and ripple on @e12. "So it taps by name, not by pixel". Whoosh at 43.
  43-62    flow: the real 10-step run (2x) beside its checklist; each tick lands on the real step end. "Then it runs the whole test". Result: 10 steps passed, 24.7 s. Whoosh at 62.
  62-74    evidence: assertVisible "505" fails; the real error and the visible elements. "When it fails, it shows why".
  73.6-86.6  capture: phone_screenshot, phone_record_start/stop and phone_create_artefact with the real results (1440 x 3120 PNG; 30.8 s video, 41 screenshots; "Calculator check"), over the app's Library and Artefacts tabs.
  86.6-97.4  payoff: the Mac window with the live mirror, the agent clients land. Riser into impact at 92.03.
  97.4-109   claim and end card: "Real phone. Real taps. Real proof." then PhoneExplorer, phoneexplorerapp.vercel.app, held 7 s.
BANNED:  glow, particles, three cards in a row, a title over a dimmed screenshot, text drifting after it lands, the logo docked in a corner, tilting product UI, made-up numbers.
QA:      4 s (miss), 13 s (reveal), 25 s (tags on buttons), 38 s (ring on ×), 55 s (flow mid-run), 68 s (failure card), 80.5 s (capture), 92 s (impact), 106 s (end card).
