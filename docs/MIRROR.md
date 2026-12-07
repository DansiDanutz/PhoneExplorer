# Live mirror and desktop mode

The **Live** and **Desktop** buttons on the stage (shown for a connected Android phone) replace the
screenshot preview (~1 frame/s) with a scrcpy H.264 stream decoded on the GPU via WebCodecs.

| Mode | What you get | Measured on Galaxy S24+ |
| --- | --- | --- |
| Live | Phone screen at up to 1920 px, 60 fps, 12 Mbps | live in 0.8 s, ~58 fps |
| Desktop | New 1920×1080 virtual display; One UI shows its DeX-style launcher there; the phone screen is untouched | live in 0.5 s, ~48 fps |

Input goes over the same scrcpy control socket (no adb process per event):

- **Mouse**: click = tap, drag = swipe. In Desktop mode it is a real mouse (hover, right-click menus).
  In Live mode right-click = Back. Mouse buttons 4/5 = Back/Home.
- **Wheel**: scrolls where the pointer is.
- **Keyboard**: typing goes straight to the focused field. Non-ASCII text (ă, î, ș, ț, emoji) is pasted
  through the phone clipboard. Enter, Backspace, arrows, Tab, Esc and Cmd/Ctrl shortcuts are sent
  as key events (Cmd maps to Ctrl).
- **Clipboard**: Cmd+V pastes the Mac clipboard on the phone; copying on the phone fills the Mac clipboard.
- The Back/Home/Recents/volume/power controls go through the mirror while it runs.

Code: `src/main/services/scrcpy-mirror.ts` (session), `src/main/mirror-ipc.ts` (IPC, clipboard),
`src/main/services/mirror-input.ts` (input validation), `src/renderer/src/hooks/useMirrorStream.ts`
(decoder), `src/renderer/src/components/LiveMirror.tsx` (input + UI).
