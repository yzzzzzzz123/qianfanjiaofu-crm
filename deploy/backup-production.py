"""Verified daily production snapshots; never opens a local preview database."""
import json
from pathlib import Path
import subprocess
from datetime import datetime, timezone


def main():
    project = Path('/srv/qianfanjiaofu-crm')
    if not Path('/opt/qianfan-node24/bin/node').is_file() or not project.is_dir():
        raise RuntimeError('Run only in the configured production root filesystem')
    parent = Path('/srv/qianfanjiaofu-crm-backups')
    parent.mkdir(mode=0o700, exist_ok=True)
    destination = parent / datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S.%fZ')
    tool = project / 'deploy/backup_restore.py'
    subprocess.run(['/usr/bin/python3', '-B', str(tool), 'backup', '--project', str(project), '--out', str(destination)], check=True)
    subprocess.run(['/usr/bin/python3', '-B', str(tool), 'verify', '--backup', str(destination)], check=True)
    # Keep recovery bundles. Retention is an explicit operator action.
    print(json.dumps({'backup': str(destination), 'verified': True}))


if __name__ == '__main__':
    main()
