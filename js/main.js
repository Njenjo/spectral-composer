import * as C from './core.js'; import * as A from './audio.js'; import * as V from './view.js'; import * as TL from './tools.js'; import * as P from './panels.js'; import * as TR from './trace.js';
window.SC = { C, A, V, TL, P, TR, S: C.S }; // for the console
await C.boot(); await C.loadOwn(); P.start(); const L = await (await fetch('/api/list')).json().catch(() => ({ examples: [] })), q = new URLSearchParams(location.search).get('open') ?? (L.examples[0] ? 'examples/' + L.examples[0] : '');
const blank = () => C.openProject({ ...C.newProject(), layers: [C.newLayer('synth', { name: 'Drawing 1' })] });
if (q && q !== 'new') try { await C.openProject(await (await fetch(q.split('/').map(encodeURIComponent).join('/'))).json()); } catch (e) { console.error(e); C.toast('Could not open ' + q, true); await blank(); } else await blank();
SC.setSound = P.setSound; TL.setTool('draw'); window.ready = true;
new EventSource('/api/alive'); // tells the launcher's server that a window is open
