"""Start the local server: public site at /, admin tool at /admin/.

    python server.py [--port 8767]
"""

from __future__ import annotations

import argparse

from local.web import make_server


def main() -> None:
    parser = argparse.ArgumentParser(description="Setlist Playlists local server")
    parser.add_argument("--bind", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8767)
    args = parser.parse_args()
    server = make_server(args.bind, args.port)
    print(f"Setlist Playlists: http://{args.bind}:{args.port}/  (admin: /admin/)", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
