# Run: python server.py   then open http://localhost:8000
import html, json, pathlib, re, webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs
from urllib.request import Request, urlopen

PAGE = pathlib.Path(__file__).with_name('index.html')
LINK = re.compile(r'(skills\.google|cloudskillsboost\.google)/public_profiles/([0-9a-f-]{36})', re.I)

def clean(s):
    s = re.sub(r'(?is)<(script|style).*?</\1>', '', s)
    s = html.unescape(re.sub(r'<[^>]+>', '\n', s))
    return re.sub(r'\n\s*\n', '\n', s).strip()

def fetch(url):
    req = Request(url, headers={'User-Agent': 'Mozilla/5.0', 'Accept-Language': 'en-US'})
    with urlopen(req, timeout=20) as r:
        return r.read().decode('utf-8', 'replace')

def profile(link):
    m = LINK.search(link)
    if not m:
        return 400, {'error': 'Not a public profile link'}
    try:
        page = fetch(f'https://www.{m[1]}/public_profiles/{m[2]}')
    except Exception as e:
        return 502, {'error': f'Could not reach Google Skills ({e})'}
    images = {}
    for tag in re.findall(r'(?i)<img[^>]*>', page):
        alt = re.search(r'alt=["\']Badge for ([^"\']+)', tag, re.I)
        src = re.search(r'src=["\'](https:[^"\']+)', tag, re.I)
        if alt and src:
            images[clean(alt[1])] = src[1]
    name = re.search(r'(?is)<h1[^>]*>(.*?)</h1>', page)
    avatar = re.search(r'(?i)<ql-avatar[^>]*src=["\'](https:[^"\']+)', page)
    return 200, {'name': clean(name[1]) if name else '', 'avatar': avatar[1] if avatar else '',
                 'images': images, 'text': clean(page)}

class App(BaseHTTPRequestHandler):
    def do_GET(self):
        u = urlparse(self.path)
        if u.path == '/api/profile':
            code, data = profile(parse_qs(u.query).get('url', [''])[0])
            body, kind = json.dumps(data).encode(), 'application/json'
        elif u.path in ('/', '/index.html'):
            code, body, kind = 200, PAGE.read_bytes(), 'text/html; charset=utf-8'
        else:
            code, body, kind = 404, b'Not found', 'text/plain'
        self.send_response(code)
        self.send_header('Content-Type', kind)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

if __name__ == '__main__':
    server = ThreadingHTTPServer(('127.0.0.1', 8000), App)
    print('BadgeOrbit is running at http://localhost:8000  (Ctrl+C to stop)')
    webbrowser.open('http://localhost:8000')
    server.serve_forever()
