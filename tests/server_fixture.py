"""Run the application with an isolated schema, temporary uploads and a mock OBS bridge."""
import importlib.util
from contextlib import closing, contextmanager
from pathlib import Path
import re
import shutil
import sqlite3
import tempfile
from unittest.mock import patch

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]


@contextmanager
def isolated_server():
    with tempfile.TemporaryDirectory(prefix="iidx-api-test-") as d:
        temporary = Path(d)
        for dirname in ("server/static", "server/uploads", "data"):
            (temporary / dirname).mkdir(parents=True)
        path = temporary / "server/main.py"
        shutil.copy2(ROOT / "server/main.py", path)
        seed = (ROOT / "data/build_database.py").read_text(encoding="utf-8")
        ddl = re.search(r'cur\.executescript\("""(\s*CREATE TABLE IF NOT EXISTS songs[\s\S]*?)"""\)', seed)[1]
        with closing(sqlite3.connect(temporary / "data/iidx_database.sqlite3")) as conn, conn:
            conn.executescript(ddl)
            conn.execute("ALTER TABLE scores ADD COLUMN source TEXT")
        spec = importlib.util.spec_from_file_location("test_iidx_server", path)
        server = importlib.util.module_from_spec(spec)
        with patch("core_engine.obs_bridge.OBSAutoBridge"):
            spec.loader.exec_module(server)
        with TestClient(server.app) as client:
            yield server, client, temporary
