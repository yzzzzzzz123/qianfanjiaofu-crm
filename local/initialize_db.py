"""Apply the same SQLite migrations for the workbench and the workbook importer."""

import sqlite3
import sys
from contextlib import closing
from pathlib import Path

from delivery_db import enable_wal, ensure_schema


def initialize(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(path, timeout=15)) as db:
        db.execute("PRAGMA foreign_keys = ON")
        enable_wal(db)
        with db:
            db.execute("BEGIN IMMEDIATE")
            ensure_schema(db)


if __name__ == "__main__":
    initialize(Path(sys.argv[1]))
