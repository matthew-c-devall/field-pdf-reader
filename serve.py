"""Tiny local server for Field PDF Reader. Only listens on this computer (127.0.0.1)."""
import http.server, os, sys, webbrowser, functools
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
ROOT = os.path.dirname(os.path.abspath(__file__))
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
srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(H, directory=ROOT))
url = f'http://localhost:{PORT}/'
print(f'Field PDF Reader running at {url}  (close this window to stop)')
if '--no-browser' not in sys.argv: webbrowser.open(url)
srv.serve_forever()
