// Films the stage: a short video to share, with the song if there is one.
import { listen } from './beat.js';
import { $, button, chips, el, slider, toggle } from './ui.js';
import { saveFile } from './save.js';

const SHAPES = { tall: ['Tall', 9, 16], square: ['Square', 1, 1], wide: ['Wide', 16, 9] };
const FORMATS = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1.42E01F,mp4a.40.2', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'];
const set = { shape: 'tall', seconds: 8, turn: true, sound: true, sign: true };

export function setupClip({ state, viewer, say, setPlaying, player }) {
  const box = $('clip'), format = window.MediaRecorder && FORMATS.find(f => MediaRecorder.isTypeSupported(f));
  let result = null, stop = null;

  const draw = () => {
    const song = !!state.doc.music;
    $('clipBody').replaceChildren(
      ...result ? [el('video', { src: result.url, controls: true, loop: true, playsInline: true }), button('Save the video', async () => {
        try { await saveFile(state.avatar.name.replace(/\.\w+$/, '') + result.end, result.blob); } catch (e) { console.error(e); say(`Not saved. ${e.message ?? e.code}`); }
      }, 'main wide'), button('Film again', () => { forget(); draw(); })]
        : [chips(set.shape, Object.fromEntries(Object.entries(SHAPES).map(([k, [text]]) => [k, text])), k => { set.shape = k; draw(); }, { columns: 3 }),
          slider('Length', set.seconds, [3, 30, 1], v => `${v} s`, v => { set.seconds = v; }),
          toggle('Turn once around the model', set.turn, v => { set.turn = v; }),
          ...song ? [toggle('With the song', set.sound, v => { set.sound = v; })] : [],
          toggle('Show the name of this website', set.sign, v => { set.sign = v; }),
          el('p', { className: 'hint', textContent: 'It films from where you are looking now. Keep this page open while it records.' }),
          button('Start filming', film, 'main wide')]);
  };
  const forget = () => { if (result) URL.revokeObjectURL(result.url); result = null; };

  async function film() {
    box.close();
    const [, a, b] = SHAPES[set.shape], short = matchMedia('(pointer:coarse)').matches ? 720 : 1080, k = short / Math.min(a, b), width = Math.round(a * k), height = Math.round(b * k);
    const page = Object.assign(document.createElement('canvas'), { width, height }), g = page.getContext('2d'), before = { floor: viewer.floor.visible, handles: viewer.handles.object, playing: state.playing, camera: viewer.camera.position.clone() };
    let audio = null;
    try {
      say('Getting ready…');
      const stream = page.captureStream(30);
      let start = () => { const from = performance.now(); return () => (performance.now() - from) / 1000; };
      if (set.sound && state.doc.music) {
        const song = await listen(state.files.get(state.doc.music.file)), context = audio = new AudioContext(), source = context.createBufferSource(), out = context.createMediaStreamDestination();
        await context.resume();
        source.buffer = song.sound; source.loop = true;
        source.connect(out); source.connect(context.destination);
        stream.addTrack(out.stream.getAudioTracks()[0]);
        start = () => { const from = context.currentTime; source.start(); return () => context.currentTime - from; };
      }
      player.pause();
      await document.fonts.load('400 40px "Rem Nouveau"', "REM'S").catch(() => {});
      viewer.floor.visible = false; viewer.handles.detach(); viewer.controls.enabled = false;
      viewer.fixed = [width, height]; viewer.resize();
      const from = viewer.camera.position.clone().sub(viewer.controls.target), recorder = new MediaRecorder(stream, { mimeType: format, videoBitsPerSecond: 12e6 }), parts = [];
      recorder.ondataavailable = e => { if (e.data.size) parts.push(e.data); };
      const ended = new Promise((ok, no) => { recorder.onstop = ok; recorder.onerror = e => no(e.error ?? new Error('The recorder stopped.')); });
      $('filming').hidden = false; say('');
      const time = start();
      state.clock = time; setPlaying(true);
      let last = 0;
      viewer.before = () => {
        if (!set.turn) return;
        viewer.camera.position.copy(from).applyAxisAngle(viewer.camera.up, 2 * Math.PI * Math.min(1, time() / set.seconds)).add(viewer.controls.target);
      };
      viewer.after = () => {
        g.drawImage(viewer.canvas, 0, 0, width, height);
        if (set.sign) sign(g, width, height);
        const t = time();
        if (Math.floor(t) !== last) { last = Math.floor(t); $('filmTime').textContent = `Filming… ${Math.max(0, set.seconds - last)} s`; }
        if (t >= set.seconds && recorder.state === 'recording') recorder.stop();
      };
      $('filmTime').textContent = `Filming… ${set.seconds} s`;
      let given = false;
      stop = () => { given = true; if (recorder.state === 'recording') recorder.stop(); };
      recorder.start(500);
      await ended;
      if (!given) {
        const blob = new Blob(parts, { type: format.split(';')[0] });
        forget();
        result = { blob, url: URL.createObjectURL(blob), end: format.startsWith('video/mp4') ? '.mp4' : '.webm' };
      }
    } catch (e) { console.error(e); say(`Could not film. ${e.message}`); }
    viewer.before = viewer.after = viewer.fixed = state.clock = null;
    viewer.floor.visible = before.floor; viewer.controls.enabled = true; viewer.camera.position.copy(before.camera);
    if (before.handles) viewer.handles.attach(before.handles);
    viewer.resize(); setPlaying(before.playing); $('filming').hidden = true;
    audio?.close();
    if (result) { draw(); box.showModal(); }
  }
  function sign(g, w, h) {
    const s = Math.min(w, h) * 0.034;
    g.textAlign = 'center'; g.fillStyle = '#fff'; g.shadowColor = '#000a'; g.shadowBlur = s * 0.4;
    g.font = `400 ${s * 1.25}px "Rem Nouveau",sans-serif`; g.fillText("REM's VRM Editor", w / 2, h - s * 2.1);
    g.font = `500 ${s * 0.66}px Saira,sans-serif`; g.fillText('remukigumo.github.io/REM-s-VRM-Editor', w / 2, h - s * 1.1);
    g.shadowBlur = 0;
  }
  $('filmStop').onclick = () => stop?.();
  $('clipClose').onclick = () => box.close();
  $('clipBtn').onclick = () => { if (!format) return say('This browser cannot record video.'); forget(); draw(); box.showModal(); };
}
