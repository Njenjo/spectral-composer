# Spectral Composer

Compose by drawing on a spectrogram. Lines are splines, the splines are the sound, and adjustable noise bends them away from perfection.

It runs locally in your browser. No build step, no dependencies to install, nothing is uploaded.

## Start

You need [Python 3.8+](https://www.python.org/downloads/) and a recent Chrome or Edge.

```
git clone https://github.com/Njenjo/spectral-composer.git
cd spectral-composer
python serve.py --open
```

On Windows you can double-click `Spectral Composer.cmd` instead. Close the window to stop the app.

## What it does

- **Layers.** Each layer is a recording or a drawing, with its own spectrogram colours, blending, volume, filters and reverb.
- **Drawing.** Sketch freehand, place spline points, drag straight notes, or fill boxes with noise. Brushes make lines louder, push them around, distort them or erase them.
- **Instruments.** Violin, cello, double bass, string section, flute, oboe, clarinet, bassoon, French horn, pipe organ, choir, piano, harp, guitar, glockenspiel, hand chimes and wine glass, all measured from real recordings.
- **Your own instruments.** Record with a microphone, or load a file, and draw with that sound.
- **Sound.** Overtones with drawable levels, breath noise, and ensembles of up to 16 players.
- **Distortion.** Stack wander, jitter, drift, vibrato, random steps, dropouts and slides on pitch, loudness, timing, brightness, breath or panning. Apply them to a layer or to selected lines. The dotted line is what you drew; the solid line is what you hear.
- **Auto-trace.** Turns a recording into editable spline layers, plus a noise layer for what lies between the notes. The Follow tool traces a single line.
- **Helpers.** Snap to a key, a beat grid or the brightest nearby line. Smooth, simplify, straighten, tune and harmonise.
- **Export.** 24-bit WAV and PNG.

Press `?` in the app for all shortcuts. Filters and reverb are heard and exported, but not drawn in the spectrogram.

## Measured instruments

Each instrument is a footprint of real single-note recordings: how loud every overtone is from the attack onwards, how the pitch moves, where the partials really sit, and the noise in between. Notes between the recorded ones are blended, and loud notes use the loud recordings.

Checked against the recordings, the average spectrogram error is 1 to 6 dB for the notes the footprints were built from, and 5 to 9 dB for notes held back from the measurement. For comparison, a soft and a loud take of the same note differ by 4 to 11 dB in the same libraries. Attacks are the least exact part. Note endings are a simple fade, not a measured release.

The choir is built differently: 20 singers are measured one by one, and every voice on a line is another person, with their own vowel colour, unsteadiness and slight vibrato. They start, stop, tune and balance as unevenly as the singers of a recorded 16-voice choir do. Natural movement at 0 turns that off.

The scripts are in `tools/footprints/` (they need NumPy and SciPy; `choir.py` makes the choir). Sources and licences are in [CREDITS.md](CREDITS.md).

## Make your own instrument

Press **New instrument** and record, choose files, or use a sound that is already in the project.

1. The app finds the single notes and their pitches. Click a note to hear it, correct its pitch, or switch it off. Drag across the wave to mark a note yourself.
2. Check the type: held, plucked or struck, bell, or rubbed glass. The app suggests one.
3. Press **Listen** to try it, then **Create**. It appears under *My instruments* in the preset list.

One note is enough to start. A few notes across the range, some soft and some loud, sound far more natural. Play one note at a time, let it ring out, and leave a short pause between notes: the app uses the pauses to learn and remove the background noise. Chords and mixes do not work well, because only the overtones of one pitch are measured.

Your instruments are files in `instruments/`, which Git ignores. A project only stores which instrument it uses, so send the instrument file along with it. Drop such a file on the window to add it. Only use recordings you have the right to use.

## How it works

Workers turn splines and noise into partials. WebGPU sums the oscillators and computes a spectrogram with long windows for low notes and short ones for high notes, and WebGL draws it. Without WebGPU, everything runs on the CPU, more slowly.

| File | Role |
| --- | --- |
| `serve.py` | Local server on 127.0.0.1, saves projects and exports |
| `js/engine.js` | Splines, noise, synthesis, spectrogram, line tracing |
| `js/gpu.js` | WebGPU version of synthesis and spectrogram |
| `js/worker.js` | Runs the engine off the main thread |
| `js/core.js` | Project state, undo, tile rendering, files |
| `js/audio.js` | Playback, mixing and WAV export |
| `js/trace.js` | Auto-trace |
| `js/measure.js` | Finds notes in a recording and measures them |
| `js/maker.js` | The New instrument window |
| `footprints/` | One measured instrument per file |
| `js/view.js`, `js/tools.js`, `js/panels.js` | Display, drawing tools, panels |

Projects and imported sounds are saved in `projects/`, exports in `exports/`, your instruments in `instruments/`. Git ignores all three. A project placed in `examples/` opens at startup.

## Tests

Run `python serve.py`, then open <http://127.0.0.1:8767/tests/engine.html>. The page checks tuning, levels, tile joins, tracing, measuring, and that the GPU and CPU agree.

## Status

Early version. The sound engine has tests; the editor does not yet, so expect rough edges.

## License

Free for noncommercial use under the [PolyForm Noncommercial License 1.0.0](LICENSE). You may use, change and share it, or any part of it, for any noncommercial purpose, as long as you pass on the license and its notice.

**Commercial use** needs a separate agreement. To ask for one, [open an issue](https://github.com/Njenjo/spectral-composer/issues/new).

`footprints/choir.json` is the exception: it is CC BY 4.0. See [CREDITS.md](CREDITS.md).
