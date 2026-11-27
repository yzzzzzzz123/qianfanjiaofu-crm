import hashlib
import os
from pathlib import Path
import sqlite3
import tempfile
import unittest
from contextlib import closing

from backup_restore import backup, restore, verify


class RecoveryTest(unittest.TestCase):
    def test_live_wal_verified_restore_and_no_overwrite(self):
        base = Path(r"D:/CodexRuntime/qianfanjiaofu-crm/backup-tests") if os.name == "nt" else Path(tempfile.gettempdir())
        base.mkdir(mode=0o700, parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=base) as workspace:
            root = Path(workspace)
            live, snap, staged = [root / x for x in ("application","snapshot","restored")]
            data = live / ".private" / "data"
            data.mkdir(parents=True)
            (live / ".private" / "enterprise").mkdir()
            file = live / ".private" / "imported" / "versions" / "v" / "files" / "test.txt"
            file.parent.mkdir(parents=True)
            file.write_bytes(b"source artifact")
            env = root / "service.env"
            env.write_text("PORT=8810\n",encoding="utf8")
            with closing(sqlite3.connect(data / 'delivery.sqlite3')) as connection:
                connection.executescript("""
                    PRAGMA application_id=0x514a4643;
                    PRAGMA journal_mode=WAL;
                    PRAGMA wal_autocheckpoint=0;
                    CREATE TABLE current_import(version TEXT);
                    CREATE TABLE source_files(version TEXT, path TEXT, sha256 TEXT);
                    CREATE TABLE schema_migrations(version INTEGER);
                    CREATE TABLE records(value TEXT);
                    INSERT INTO records VALUES('committed in WAL');
                """)
                connection.execute("INSERT INTO source_files VALUES('v','test.txt',?)", (hashlib.sha256(file.read_bytes()).hexdigest(),))
                connection.commit()
                self.assertTrue((data / "delivery.sqlite3-wal").stat().st_size)
                backup(live, snap, env)
                self.assertEqual(restore(snap, staged)["database"]["source_files_checked"],1)
                self.assertFalse((staged/".private/data/delivery.sqlite3-wal").exists())
                self.assertTrue((staged/".private/enterprise").is_dir())
                self.assertEqual((staged/"environment/qianfanjiaofu-crm.env").read_bytes(),env.read_bytes())
                with closing(sqlite3.connect((staged/'.private/data/delivery.sqlite3').as_uri()+'?mode=ro',uri=True)) as result:
                    self.assertEqual(result.execute('SELECT value FROM records').fetchone(),('committed in WAL',))
                with self.assertRaises(ValueError):
                    restore(snap, live)
                changed=snap/file.relative_to(live)
                changed.write_bytes(b"changed")
                with self.assertRaises(ValueError):
                    verify(snap)
                with self.assertRaises(ValueError):
                    restore(snap,root/'must-not-exist')
                self.assertFalse((root/'must-not-exist').exists())
                self.assertEqual(file.read_bytes(),b"source artifact")


if __name__ == "__main__":
    unittest.main()
