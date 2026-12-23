# REM's VRM Editor

A 3D workspace for VRM avatars and world objects, made for the game MEs. Drop in a `.vrm` or a `.glb`, change it, save it.

- **Face:** a loop of blinks, smiles, winks, moods and glances, moved by dragging on the timeline
- **Look:** select a part, a loose piece, a colour or a painted area, then change its colour, material (toon, PBR, metal, chrome, glass, neon, latex, velvet), glow, moving pattern or movement. Stickers put any picture on skin, clothes or an object
- **Objects:** drag `.glb` files onto the avatar, turn and size them, make them float, spin, swing, pulse or flap like wings. Objects that come with their own animation keep it
- **Extras:** petals, bubbles, bats and sparkles, and softer hair that stays out of the body
- **Music:** a song with volume and distance. Glows and movements can follow its beat
- **World:** lamps in a house, with their light painted softly onto its walls, floors and ceilings
- **World objects:** any part can float, spin, swing, sway in the wind, pulse or flap, together or every copy by itself. Up to 8 sounds, each at its own spot
- **Film a clip:** a short video of the finished avatar, with its song
- **Check:** the MEs limits, fewer triangles for avatars and for any other `.glb`, and "Make it lighter" for world objects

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
| `sticker.js` | Reads the pictures for stickers and removes plain backgrounds |
| `live.js`, `props.js` | Keep the avatar, objects and particles on screen in step with the document |
| `paint.js` | Brush and same-colour picker |
| `objects.js`, `particles.js`, `hair.js` | Attached files, particles, hair springs |
| `movers.js`, `move.js` | Moving parts of world objects: the groups and their shapes, and the controls |
| `sounds.js` | Sounds at a spot in the World tab |
| `physics.js` | Sliders for hair, chest, skirt and other springs, and the movements that show them |
| `bones.js` | Leaves unused joints out of the skins |
| `companions.js`, `items.js` | Puts objects on the head, shoulder, hand and so on by measuring the avatar, and the built-in items |
| `seasons.js` | Finds the clothes and gives them seasonal colours and particles |
| `beat.js` | Finds the beat in a song |
| `loop.js` | Timing of the loop and all movements |
| `export.js` | Writes the new `.vrm` or `.glb` |
| `glb.js`, `rig.js` | The file format, and where bones and objects sit |
| `unpack.js` | Opens any `.glb`, also Draco and Meshopt compressed ones, and tidies it |
| `base.js`, `features.js` | Tools that change the opened file itself, step by step, and the list of features |
| `lighten.js`, `hidden.js`, `joining.js` | "Make it lighter" for world objects: finds faces nobody can see, joins shapes and materials, shrinks pictures |
| `lights.js`, `lightmaths.js` | Painted lamp light: the lamps on screen, the painted file, and the maths of light and shadow |
| `check.js`, `licence.js` | The MEs limits, and the maker's rules |
| `audit.js` | The check of world objects: what may not work, what costs frames, and repairs |
| `switches.js` | Which parts are solid, and the shadow switch |
| `viewer.js`, `room.js` | Camera, light, glow, handles |
| `shrinker.js` | "Shrink a GLB" |
| `clip.js`, `help.js` | "Film a clip", and the five-step tour on the first visit |
| `projects.js`, `save.js` | Saved projects, and handing over the finished file |

`tools/make_font.py` draws the title font, Rem Nouveau, which was made for this site. `vendor/` holds three.js, three-vrm, meshoptimizer and the Draco decoder with their licences.

## What the export does for MEs

- One loop only: an animation already in the file is repeated to fit and joined with the new one.
- Face shapes are copied, so the avatar's own expressions keep working.
- Three "keep-alive" joints move by half a millimetre. Without a moving joint MEs freezes a face loop after 2 seconds.
- Objects, moving pieces and particles are real joints of the skeleton.
- Painted areas and stickers become thin copies of the surface just above it, with their own material.
- On VRM 0.x avatars, parts with an animated colour change from toon to plain glTF materials, because MEs does not animate toon ones.
