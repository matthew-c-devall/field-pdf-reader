"""Tiny local server for Field PDF Reader. Only listens on this computer (127.0.0.1)."""
import errno, functools, http.server, os, signal, sys, urllib.error, urllib.request, webbrowser

# Shell launchers may start this in the background, which can ignore SIGINT.
# Restore the default handler so Ctrl+C still stops the server cleanly.
signal.signal(signal.SIGINT, signal.default_int_handler)

NO_BROWSER = '--no-browser' in sys.argv
args = [a for a in sys.argv[1:] if a != '--no-browser']
try:
    PORT = int(args[0]) if args else 8765
except ValueError:
    print('Usage: python3 serve.py [port] [--no-browser]')
    sys.exit(1)

ROOT = os.path.dirname(os.path.abspath(__file__))
URL = f'http://localhost:{PORT}/'


class H(http.server.SimpleHTTPRequestHandler):
    # explicit types: Windows registry sometimes maps .js to text/plain, which breaks the app
    extensions_map = {'': 'application/octet-stream', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript',
                      '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json',
                      '.gz': 'application/octet-stream', '.png': 'image/png', '.svg': 'image/svg+xml', '.txt': 'text/plain'}
    def log_message(self, *a): pass
    def do_GET(self):
        if self.path.split('?')[0] == '/__ping':      # same check-in the Windows server answers
            self.send_response(204); self.end_headers(); return
        super().do_GET()
    def end_headers(self):
        self.send_header('Cache-Control', 'no-cache'); super().end_headers()


def open_browser():
    if NO_BROWSER:
        return
    try:
        opened = webbrowser.open(URL)
    except Exception:
        opened = False
    if not opened:
        print(f'Open this address in your browser: {URL}')


def already_running():
    try:
        with urllib.request.urlopen(f'http://127.0.0.1:{PORT}/__ping', timeout=1) as resp:
            return resp.status == 204
    except (urllib.error.URLError, TimeoutError, OSError):
        return False


def port_in_use(exc):
    codes = {errno.EADDRINUSE, getattr(errno, 'WSAEADDRINUSE', 10048)}
    return getattr(exc, 'errno', None) in codes or getattr(exc, 'winerror', None) in codes


try:
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(H, directory=ROOT))
except OSError as exc:
    if port_in_use(exc) and already_running():
        print(f'Field PDF Reader is already running at {URL}')
        open_browser()
        sys.exit(0)
    if port_in_use(exc):
        print(f'Port {PORT} is already in use. Close the other program, or start with: python3 serve.py 8766')
        sys.exit(1)
    print(f'Could not start the local server: {exc}')
    sys.exit(1)

print(f'Field PDF Reader running at {URL}  (close this window to stop)')
open_browser()
try:
    srv.serve_forever()
except KeyboardInterrupt:
    print('\nStopped.')
finally:
    srv.server_close()
