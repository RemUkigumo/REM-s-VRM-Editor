# REM's VRM Editor

A website that animates VRM avatars for the game MEs. Drop in a `.vrm`, set it up, save it.

- **Face:** a loop of blinks, smiles and winks
- **Colour:** glow, colour change or fade for any part
- **Objects:** attach `.glb` files to a bone and make them float, spin, swing or pulse
- **Music:** a song with volume and distance
- **Check:** triangles, bones, file size and the 2-second face freeze

Everything runs in the visitor's browser. Avatars are never uploaded, and there is no server and no AI.

## Running it

There is nothing to build. Any static host works, including GitHub Pages. On your own computer:

    npx serve .

## Where things are

| File | What it does |
|---|---|
| `js/main.js` | The page: opening files, tabs, controls, every frame |
| `js/avatar.js` | Loads the avatar, finds its face shapes and parts |
| `js/loop.js` | Timing of the loop. The viewer and the export both use it |
| `js/export.js` | Writes the new `.vrm` |
| `js/glb.js` | Reads and writes the file format |
| `js/rig.js` | Bones and where objects sit |
| `js/check.js` | The MEs limits |
| `js/viewer.js` | Camera, light, tapping on parts |
| `tools/make_font.py` | Draws the title font, Rem Nouveau, which was made for this site |
| `vendor/` | three.js and three-vrm, with their licences |

## What the export does for MEs

- One loop only: an animation already in the file is repeated to fit and joined with the new one.
- Face shapes are copied, so the avatar's own expressions keep working.
- Three "keep-alive" joints move by half a millimetre. Without a moving joint MEs freezes a face loop after 2 seconds.
- Attached objects are real joints of the skeleton.
- On VRM 0.x avatars, parts with an animated colour change from toon to plain glTF materials, because MEs does not animate toon ones.
