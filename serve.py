import io
import json
import os
import ssl
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit


LOCAL_ROUTE = "/local-scores/"
SCORE_EXTENSIONS = {".musicxml", ".xml", ".mxl"}


def is_score(path):
    return path.suffix.lower() in SCORE_EXTENSIONS and not path.is_symlink() and path.is_file()


def score_catalog(directory):
    manifest = directory / "catalog.json"
    try:
        metadata = json.loads(manifest.read_text(encoding="utf-8")) if manifest.is_file() else {}
    except (OSError, ValueError):
        metadata = {}
    if not isinstance(metadata, dict):
        metadata = {}
    files = sorted((file.name for file in directory.iterdir() if is_score(file)), key=str.casefold)
    entries = []
    for filename in files:
        score = metadata.get(filename)
        if not isinstance(score, dict):
            score = {}
        entries.append({**score, "filename": filename})
    return entries


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=Path(__file__).with_name("web"), **kwargs)

    def send_head(self):
        path = urlsplit(self.path).path
        if not path.startswith(LOCAL_ROUTE):
            return super().send_head()

        name = unquote(path[len(LOCAL_ROUTE):])
        if not name:
            data = json.dumps(score_catalog(local_scores)).encode()
            return self.send_local_score(io.BytesIO(data), len(data), "application/json")

        file = local_scores / name
        if name == file.name and is_score(file):
            try:
                stream = file.open("rb")
            except OSError:
                pass
            else:
                return self.send_local_score(stream, os.fstat(stream.fileno()).st_size, "application/octet-stream")

        self.send_error(404)
        return None

    def send_local_score(self, stream, length, content_type):
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(length))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        return stream


if __name__ == "__main__":
    port, directory, cert, key = sys.argv[1:]
    local_scores = Path(directory)
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(cert, key)
    with ThreadingHTTPServer(("127.0.0.1", int(port)), Handler) as server:
        server.socket = tls.wrap_socket(server.socket, server_side=True)
        host, port = server.server_address
        print(f"Serving HTTPS on {host} port {port} (https://{host}:{port}/)")
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
