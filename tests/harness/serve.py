#!/usr/bin/env python3
"""Static server for the Notes harness that mirrors the real Nex host headers
(Access-Control-Allow-Origin: * on every response so ES modules load from the
sandboxed iframe's opaque origin).

Usage: python3 tests/harness/serve.py [port]  (default 8791)
"""

import http.server
import os
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def end_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt, *args):
        pass


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8791
    server = http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler)
    print(f"harness serving {ROOT} on http://127.0.0.1:{port}/tests/harness/index.html")
    server.serve_forever()


if __name__ == "__main__":
    main()
