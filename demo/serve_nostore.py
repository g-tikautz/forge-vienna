import sys
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer


class NoStoreHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


port = int(sys.argv[1])
directory = sys.argv[2] if len(sys.argv) > 2 else "."
handler = partial(NoStoreHandler, directory=directory)
ThreadingHTTPServer(("127.0.0.1", port), handler).serve_forever()
