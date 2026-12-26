"""Local server for Spectral Composer. Serves this folder on 127.0.0.1 and lets the app save projects and exports."""
import http.server, json, os, re, shutil, subprocess, sys, threading, time, urllib.parse
ROOT = os.path.dirname(os.path.abspath(__file__)); PORT = int(os.environ.get('PORT', 8767)); DIRS = {'projects': '.json', 'exports': None, 'instruments': '.json'}
LIVE = {'n': 0, 'last': None}; LOCK = threading.Lock()   # open app windows, each holding one /api/alive connection
class H(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.js': 'text/javascript', '.mjs': 'text/javascript'}
    def __init__(s, *a, **k): super().__init__(*a, directory=ROOT, **k)
    def log_message(s, *a): pass
    def ok_host(s): return s.headers.get('Host', '') in (f'127.0.0.1:{PORT}', f'localhost:{PORT}')
    def end_headers(s): s.send_header('Cache-Control', 'no-store'); super().end_headers()
    def send_json(s, o, code=200):
        b = json.dumps(o).encode(); s.send_response(code); s.send_header('Content-Type', 'application/json'); s.send_header('Content-Length', str(len(b))); s.end_headers(); s.wfile.write(b)
    def do_GET(s):
        if not s.ok_host(): return s.send_error(403)
        if s.path == '/api/list':
            ls = lambda d: sorted((f for f in os.listdir(os.path.join(ROOT, d)) if f.endswith('.json')), key=str.lower) if os.path.isdir(os.path.join(ROOT, d)) else []
            def about(f): # an instrument's name, without sending its data
                try:
                    with open(os.path.join(ROOT, 'instruments', f), encoding='utf-8') as h: j = json.load(h)
                    return {'id': f[:-5], 'name': str(j.get('name') or f[:-5]), 'kind': j.get('kind'), 'rel': j.get('rel')}
                except (OSError, ValueError, AttributeError): return None
            return s.send_json({'projects': ls('projects'), 'examples': ls('examples'), 'instruments': sorted(filter(None, map(about, ls('instruments'))), key=lambda o: o['name'].lower())})
        if '/.' in urllib.parse.unquote(s.path): return s.send_error(404)   # never serve .git or .profile
        if s.path == '/api/alive':
            with LOCK: LIVE['n'] += 1; LIVE['last'] = time.time()
            try:
                s.send_response(200); s.send_header('Content-Type', 'text/event-stream'); s.end_headers()
                while True: s.wfile.write(b': on\n\n'); s.wfile.flush(); time.sleep(1.5)
            except OSError: s.close_connection = True
            finally:
                with LOCK: LIVE['n'] -= 1; LIVE['last'] = time.time()
            return
        super().do_GET()
    def do_POST(s):
        # the custom header cannot be sent cross-site without a CORS preflight, which this server never grants
        if not s.ok_host() or s.headers.get('X-Spectral') != '1': return s.send_error(403)
        m = re.fullmatch(r'/api/delete/instruments/(my-[a-z0-9-]{1,60}\.json)', s.path)
        if m:
            try: os.remove(os.path.join(ROOT, 'instruments', m[1])); return s.send_json({})
            except FileNotFoundError: return s.send_json({})
            except OSError: return s.send_error(500)
        m = re.fullmatch(r'/api/save/(projects|exports|instruments)/([^/]+)', urllib.parse.unquote(s.path)); n = int(s.headers.get('Content-Length', 0))
        if not m or not re.fullmatch(r'(?!\.)[^<>:"/\\|?*\x00-\x1f]{1,120}\.(json|wav|png|mp3|flac|ogg|m4a)', m[2]) or n > 2_000_000_000: return s.send_error(400)
        p = os.path.join(ROOT, m[1], m[2]); tmp = p + '.part'
        with open(tmp, 'wb') as f:
            while n > 0:
                c = s.rfile.read(min(n, 1 << 20))
                if not c: break
                f.write(c); n -= len(c)
        if n: os.remove(tmp); return s.send_error(400)
        os.replace(tmp, p); s.send_json({'path': p})
class S(http.server.ThreadingHTTPServer): allow_reuse_address = False; daemon_threads = True
if __name__ == '__main__':
    for d in DIRS: os.makedirs(os.path.join(ROOT, d), exist_ok=True)
    url = f'http://127.0.0.1:{PORT}/'
    try: srv = S(('127.0.0.1', PORT), H)
    except OSError: srv = None   # already running: just open another window
    if '--open' not in sys.argv:
        if not srv: sys.exit(f'Port {PORT} is in use')
        print(url, flush=True); srv.serve_forever()
    exe = next((p for p in (os.path.expandvars(r'%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe'), os.path.expandvars(r'%ProgramFiles%\Microsoft\Edge\Application\msedge.exe'), os.path.expandvars(r'%ProgramFiles%\Google\Chrome\Application\chrome.exe'), shutil.which('chrome') or '') if p and os.path.exists(p)), None)
    if srv: threading.Thread(target=srv.serve_forever, daemon=True).start()
    if exe: p = subprocess.Popen([exe, f'--app={url}', f'--user-data-dir={os.path.join(ROOT, ".profile")}', '--window-size=1600,950', '--no-first-run', '--no-default-browser-check', '--disable-background-mode'])
    else:
        import webbrowser; webbrowser.open(url); p = None
    if srv: # stop a few seconds after the last window is gone (or if none ever opens)
        t0 = time.time()
        while LIVE['n'] or time.time() - (LIVE['last'] or t0 + 115) < 5: time.sleep(.5)
        if p and p.poll() is None: p.terminate()
