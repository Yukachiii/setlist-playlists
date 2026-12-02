"""Build data/catalog.json for the published site (run by GitHub Actions).

    python tools/build_catalog.py <output path>
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from local.store import build_catalog, clean_event  # noqa: E402


def main() -> int:
    output = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("data/catalog.json")
    catalog = build_catalog()
    for event in catalog["events"]:
        clean_event(event)  # stop the deploy if any event file is invalid
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(catalog, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"{output}: {len(catalog['events'])} events")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
