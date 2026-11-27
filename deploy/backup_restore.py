"""Manual, verified snapshots of delivery CRM private state. Never targets a live restore directory."""
import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import shutil
import sqlite3
import stat
import subprocess
import sys
from contextlib import closing
from datetime import datetime, timezone


DB_FILE = ".private/data/delivery.sqlite3"
SIDECARS = {DB_FILE + suffix for suffix in ("-shm", "-wal", "-journal")}


def private_output(path):
    if not path.parent.is_dir():
        raise ValueError("Create the destination parent directory first")
    path.mkdir(mode=0o700, exist_ok=False)
    if os.name == "nt":
        ps = """
$ErrorActionPreference='Stop'
$sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
& icacls.exe $env:DELIVERY_OUTPUT_DIRECTORY /inheritance:r /grant:r ("*"+$sid+":(OI)(CI)F") "*S-1-5-18:(OI)(CI)F" | Out-Null
if($LASTEXITCODE -ne 0) { throw 'Could not set directory DACL' }
$acl=Get-Acl -LiteralPath $env:DELIVERY_OUTPUT_DIRECTORY
$unexpected=@($acl.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier]) |
  Where-Object { $_.AccessControlType -eq 'Allow' -and $_.IdentityReference.Value -notin @($sid,'S-1-3-4','S-1-5-18','S-1-5-32-544') })
if(-not $acl.AreAccessRulesProtected -or $unexpected.Count) { throw 'Unexpected directory reader' }
"""
        result = subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", ps],
                                env={**os.environ, "DELIVERY_OUTPUT_DIRECTORY": str(path)}, capture_output=True)
        if result.returncode:
            path.rmdir()
            raise ValueError("Could not protect the new backup/restore directory with a private Windows DACL")


def link(info):
    return stat.S_ISLNK(info.st_mode) or bool(getattr(info, "st_file_attributes", 0) & 0x400)


def inventory(root, prefix=".private", *, skip_active=False):
    base = root / prefix
    if not base.is_dir() or link(base.lstat()):
        raise ValueError("Private storage must be a real directory")
    files = {}
    for path in base.rglob("*"):
        name = path.relative_to(root).as_posix()
        if skip_active and name in SIDECARS | {DB_FILE}:
            continue
        info = path.lstat()
        if link(info) or not (stat.S_ISREG(info.st_mode) or stat.S_ISDIR(info.st_mode)):
            raise ValueError("Private storage contains a link or unsupported file type")
        if stat.S_ISREG(info.st_mode):
            files[name] = (info.st_size, info.st_mtime_ns, info.st_ino, stat.S_IMODE(info.st_mode))
    return files


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def directories(root, prefix=".private"):
    base = root / prefix
    return sorted([prefix, *(item.relative_to(root).as_posix() for item in base.rglob("*") if item.is_dir())])


def copy_file(source, destination, mode):
    destination.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if link(source.lstat()) or not source.is_file():
        raise ValueError("Expected a regular source file")
    with source.open("rb") as data, destination.open("xb") as output:
        shutil.copyfileobj(data, output, 1024 * 1024)
    if os.name != "nt":
        destination.chmod(0o700 if mode & 0o100 else 0o600)


def open_readonly(path, *, frozen=False):
    if not path.is_file() or link(path.lstat()):
        raise ValueError("Missing or invalid delivery database")
    uri = path.resolve().as_uri() + ("?mode=ro&immutable=1" if frozen else "?mode=ro")
    db = sqlite3.connect(uri, uri=True, timeout=20)
    db.execute("PRAGMA query_only=ON")
    if db.execute("PRAGMA application_id").fetchone()[0] != 0x514A4643:
        db.close()
        raise ValueError("Not a delivery CRM database")
    return db


def db_facts(root, hashes):
    with closing(open_readonly(root / DB_FILE, frozen=True)) as db:
        if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)] or db.execute("PRAGMA foreign_key_check").fetchone():
            raise ValueError("SQLite integrity or foreign key check failed")
        rows = db.execute("SELECT version,path,sha256 FROM source_files")
        referenced = 0
        for version, name, expected in rows:
            rel = PurePosixPath(name)
            if rel.is_absolute() or ".." in rel.parts or "\\" in name:
                raise ValueError("Invalid source attachment path")
            source_file = (PurePosixPath(".private/imported/versions") / version / "files" / rel).as_posix()
            if hashes.get(source_file) != expected:
                raise ValueError("A registered source file is missing or differs from its import digest")
            referenced += 1
        tables = [r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")]
        counts = {name: db.execute('SELECT COUNT(*) FROM "' + name.replace('"','""') + '"').fetchone()[0] for name in tables}
        for table, key in (("workspace_workload_files", "file_id"), ("workspace_customer_evidence", "checksum")):
            if table in counts:
                for reference, content in db.execute(f"SELECT {key},content FROM {table}"):
                    if hashlib.sha256(content).hexdigest() != reference:
                        raise ValueError("An embedded CRM attachment failed its content digest")
        return {"tables": counts, "source_files_checked": referenced,
                "migration": db.execute("SELECT MAX(version) FROM schema_migrations").fetchone()[0]}


def contents(root):
    files = inventory(root)
    if (root / "environment").exists():
        files.update(inventory(root, "environment"))
    if SIDECARS.intersection(files):
        raise ValueError("A frozen snapshot must not contain active SQLite sidecars")
    return {name: digest(root / name) for name in sorted(files)}


def verify(root):
    receipt = root / "manifest.json"
    if link(receipt.lstat()):
        raise ValueError("Invalid snapshot manifest")
    with receipt.open(encoding="utf8") as stream:
        manifest = json.load(stream)
    hashes = contents(root)
    if (manifest.get("format") != "qianfanjiaofu-backup-1" or hashes != manifest.get("sha256") or
            directories(root) != manifest.get("private_directories")):
        raise ValueError("Backup inventory or SHA-256 differs from manifest")
    facts = db_facts(root, hashes)
    if facts != manifest.get("database"):
        raise ValueError("Database verification differs from manifest")
    return manifest


def distinct(source, output):
    canonical = output.parent.resolve() / output.name
    installed = Path(__file__).resolve().parents[1]
    if canonical == installed or installed in canonical.parents:
        raise ValueError("Place the backup or restore staging directory outside the installed application")
    output = canonical
    if source == output or source in output.parents or output in source.parents or output.exists() or output.is_symlink():
        raise ValueError("Use a fresh destination outside the source tree")


def backup(source, output, env_file):
    distinct(source, output)
    before = inventory(source, skip_active=True)
    folders = directories(source)
    private_output(output)
    try:
        db_copy = output / DB_FILE
        for name in folders:
            (output / name).mkdir(mode=0o700, parents=True, exist_ok=True)
        # Online backup includes committed WAL content. A direct copy of the main DB can omit it.
        with closing(open_readonly(source / DB_FILE)) as live, closing(sqlite3.connect(db_copy)) as target:
            live.execute("BEGIN")
            live.execute("SELECT version FROM current_import").fetchall()
            live.backup(target)
            target.execute("PRAGMA journal_mode=DELETE")
            for name, info in before.items():
                copy_file(source / name, output / name, info[3])
        if before != inventory(source, skip_active=True) or folders != directories(source):
            raise ValueError("Private files changed during capture; retry after the change finishes")
        if env_file:
            stamp = env_file.stat()
            copy_file(env_file, output / "environment" / "qianfanjiaofu-crm.env", 0o600)
            if (env_file.stat().st_mtime_ns, env_file.stat().st_size) != (stamp.st_mtime_ns, stamp.st_size):
                raise ValueError("Service environment changed during capture; retry")
        hashes = contents(output)
        manifest = {"format": "qianfanjiaofu-backup-1", "created_at": datetime.now(timezone.utc).isoformat(),
                    "sha256": hashes, "private_directories": folders, "database": db_facts(output, hashes)}
        (output / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf8")
        return verify(output)
    except BaseException:
        shutil.rmtree(output)
        raise


def restore(bundle, output):
    distinct(bundle, output)
    manifest = verify(bundle)
    private_output(output)
    try:
        for name in manifest["private_directories"]:
            (output / name).mkdir(mode=0o700, parents=True, exist_ok=True)
        for name in manifest["sha256"]:
            copy_file(bundle / name, output / name, (bundle / name).stat().st_mode)
        hashes = contents(output)
        if hashes != manifest["sha256"] or db_facts(output, hashes) != manifest["database"]:
            raise ValueError("Restored copy failed verification")
        return manifest
    except BaseException:
        shutil.rmtree(output)
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    take = commands.add_parser("backup")
    take.add_argument("--project", required=True, type=Path)
    take.add_argument("--out", required=True, type=Path)
    take.add_argument("--env-file", type=Path)
    check = commands.add_parser("verify")
    check.add_argument("--backup", required=True, type=Path)
    recover = commands.add_parser("restore")
    recover.add_argument("--backup", required=True, type=Path)
    recover.add_argument("--into", required=True, type=Path)
    args = parser.parse_args()
    os.umask(0o077)
    if args.command == "backup":
        result = backup(args.project.resolve(), args.out.absolute(), args.env_file)
    elif args.command == "restore":
        result = restore(args.backup.resolve(), args.into.absolute())
    else:
        result = verify(args.backup.resolve())
    print(json.dumps({"operation": args.command, "verified_files": len(result["sha256"]), **result["database"]}, ensure_ascii=True))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, sqlite3.Error, subprocess.SubprocessError) as exc:
        sys.exit("Backup/restore failed: " + str(exc))
