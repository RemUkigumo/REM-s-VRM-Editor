# REM's VRM Editor

A 3D workspace for VRM avatars, made for the game MEs. Drop in a `.vrm`, change it, save it.

- **Face:** a loop of blinks, smiles, winks, moods and glances, moved by dragging on the timeline
- **Look:** select a part, a loose piece, a colour or a painted area, then change its colour, material (toon, PBR, metal, chrome, glass, neon, latex, velvet), glow, moving pattern or movement
- **Objects:** drag `.glb` files onto the avatar, turn and size them, make them float, spin, swing, pulse or flap like wings
- **Extras:** petals, bubbles, bats and sparkles, and softer hair that stays out of the body
- **Music:** a song with volume and distance
- **Check:** the MEs limits, and fewer triangles for avatars and for any other `.glb`

Undo works for everything, and projects are saved in the visitor's own browser. Avatars are never uploaded. There is no server and no AI.

## Running it

There is nothing to build. Any static host works, including GitHub Pages. On your own computer:

    npx serve .

## Where things are

`main.js` keeps one plain document with every setting. Undo, saving, the preview and the export all work from it.

| File in `js/` | What it does |
|---|---|
| `main.js`, `ui.js` | The page: opening files, tabs, controls, pointer, every frame |
| `avatar.js` | Loads the avatar, finds its face shapes and parts |
| `plan.js` | Decides which triangles belong to which selection |
| `geometry.js` | Cuts parts out, wraps patterns around them, removes triangles |
| `dress.js` | Turns a look into a glTF material. The viewer and the export both use it |
| `live.js`, `props.js` | Keep the avatar, objects and particles on screen in step with the document |
| `paint.js` | Brush and same-colour picker |
| `objects.js`, `particles.js`, `hair.js` | Attached files, particles, hair springs |
| `loop.js` | Timing of the loop and all movements |
| `export.js` | Writes the new `.vrm` |
| `glb.js`, `rig.js` | The file format, and where bones and objects sit |
| `check.js`, `licence.js` | The MEs limits, and the maker's rules |
| `viewer.js`, `room.js` | Camera, light, glow, handles |
| `shrinker.js` | "Shrink a GLB" |
| `projects.js`, `save.js` | Saved projects, and handing over the finished file |

`tools/make_font.py` draws the title font, Rem Nouveau, which was made for this site. `vendor/` holds three.js, three-vrm and meshoptimizer with their licences.

## What the export does for MEs

- One loop only: an animation already in the file is repeated to fit and joined with the new one.
- Face shapes are copied, so the avatar's own expressions keep working.
- Three "keep-alive" joints move by half a millimetre. Without a moving joint MEs freezes a face loop after 2 seconds.
- Objects, moving pieces and particles are real joints of the skeleton.
- Painted areas become thin copies of the skin just above it, with their own material.
- On VRM 0.x avatars, parts with an animated colour change from toon to plain glTF materials, because MEs does not animate toon ones.
