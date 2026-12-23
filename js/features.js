import { lighten } from './lighten.js';
import { auditFeature } from './audit.js';
import { switches } from './switches.js';
import { lights } from './lights.js';
import { moves } from './move.js';
import { sounds } from './sounds.js';
import { bones } from './bones.js';
import { physics } from './physics.js';
import { companions } from './companions.js';
import { seasons } from './seasons.js';

// Everything that was added as a unit of its own. main.js calls the hooks below; a feature only has the ones it needs.
//   id                       its settings live in doc[id]
//   blank()                  the settings of a new document
//   draw: { tab(app, box) }  adds its controls to a tab: face, look, objects, extras, music, place, check
//   sync(app)                after every change: bring the screen in step with doc[id]. May be async
//   frame(app, t, delta)     every frame, t is the time in the loop
//   opened(app), closed(app) a file was opened (also after the file below was rebuilt), or is about to go
//   hold(app)                the Object3D that the move handles should hold now, or null. moved(app, object): it was dragged
//   waiting(), release(app)   true while it waits for a tap on a spot; something else was selected, so let go. app.only(id) calls it
//   grips                    which handles it wants, such as ['translate', 'scale']
//   down(app, e, ray)        true if it takes this press; then move(app, e, ray) and up(app, e, ray) follow
//   tap(app, e, ray)         true if it used the tap
//   files(doc)               names in state.files that must be saved with the project
//   step: { key(doc), run }  changes the file itself before anything else, in the order of this list, see base.js
//   write(kit, app)          adds to the file while it is written: nodes, joints, keys (kit is described in export.js)
//   finish(g, app)           works on the finished file, as a fresh GlbEditor. Return true if something changed
export const features = [
  auditFeature, // its repairs come before every other step
  switches,
  lighten, // joins and removes; the light is painted on what is left
  lights,
  sounds,
  moves,
  companions,
  seasons,
  physics,
  bones, // last: it counts what the others left
];
