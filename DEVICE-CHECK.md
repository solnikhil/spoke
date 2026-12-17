# Device check

Manual pass on real hardware. Use synthetic phrases on a disposable board. Do not save audio or screen recordings. Choose Local for Board AI and a separately installed offline speech engine for private testing. Browser speech recognition can use a remote service even without an API key.

Run the local build on the test device and open its loopback URL. Do not expose the server to Wi-Fi. Use a touchscreen computer for the gesture checks.

## Microphone

- [ ] First press on the mic asks for permission once; Deny shows a clear message and typing still works.
- [ ] Allow, then speak one short thought: live caption appears within about two seconds and matches what was said.
- [ ] Stop listening: the thought lands on the canvas as a card and appears in the transcript panel.
- [ ] Speak in a noisy room and with a second speaker: no phantom or duplicated thoughts.
- [ ] Switch to another app or lock the screen mid-listen, then return: the mic is released and listening restarts cleanly.
- [ ] Wired and Bluetooth headsets are picked up; speaker playback causes no echo loop.
- [ ] Rotate the phone while listening: it keeps listening and the mic stays reachable.
- [ ] A browser without on-device speech recognition shows a clear fallback; typed thoughts and canvas editing still work.

## Touchscreen

- [ ] Tap every tool button with a thumb on a 360 px wide screen: the pressed state matches the tool, and nothing sits under the dock or a notch.
- [ ] Drag with Rectangle, Ellipse, Diamond and Sticky note: the preview tracks the finger with no lag and release commits exactly one item.
- [ ] Tap a shape tool then tap the canvas once: a default-size shape is placed at the finger.
- [ ] Draw (pen): a single finger leaves one smooth stroke; resting the palm or touching with a second finger leaves no stray stroke.
- [ ] Select tool: tap an item to select it, tap empty canvas to clear, drag on empty canvas to rubber-band select.
- [ ] Drag a selected item by its body: it moves with the finger, the page does not scroll or pull-to-refresh, and the context bar steps out of the way.
- [ ] In Select, drag each corner to resize, then drag the edge midpoint to move the selected item. Switch to Arrow and drag between two edge midpoints to connect the items.
- [ ] Tap Undo and Redo: each steps exactly one edit, and a finished pinch or pan is not an undo step.
- [ ] Two-finger pinch out and in: zoom follows the fingers around their midpoint and the percentage label updates; starting a pinch with one finger on an item does not move it.
- [ ] Two-finger drag pans the paper; the item stays under the fingers.
- [ ] Double-tap a sticky note or rectangle: the text editor opens, the virtual keyboard does not hide the caret, and Enter or tapping elsewhere commits.
- [ ] Long-press on the canvas does not open a text-selection or link callout.
- [ ] An incoming notification or an edge-swipe back gesture mid-drag cancels cleanly, leaving no half-drawn item.
- [ ] iOS Safari rubber-band and Android pull-to-refresh do not reload the page mid-draw.

## Report

For every miss, note the device, OS version, browser, what you touched, what you expected and what happened. File canvas or gesture defects against `Surface.tsx` and voice defects against the provider or `deepgram`/speech path that was active.
