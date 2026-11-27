"""Freeze delivery CRM source and compare production fingerprints, without publishing."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shlex
import stat
import tarfile

SKILL = Path(__file__).resolve().parents[1]
PROJECT_ROOT = SKILL.parents[1]
PROFILE = json.loads((SKILL / 'profile.json').read_text(encoding='utf-8'))
BLOCKED = {'.private', '.git', '.data', 'data', 'runtime', '.runtime', 'tmp',
           'node_modules', '__pycache__', 'backups', 'uploads', 'logs', 'remote-sqlite-runtime'}


def sha(path):
    value = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(1048576), b''):
            value.update(block)
    return value.hexdigest()


def safe_name(name):
    parts = name.split('/')
    if (not name or name.startswith('/') or '\\' in name or ':' in name or
            any(p in {'', '.', '..'} or p.lower() in BLOCKED for p in parts) or
            any(p.lower().startswith('.env') and p != '.env.example' for p in parts) or
            name.lower().endswith(('.sqlite', '.sqlite3', '.db', '.pem', '.key', '.pyc', '.log'))):
        raise ValueError('Protected or unsafe source path: ' + name)
    return name


def source_files():
    if PROJECT_ROOT.name != PROFILE['project']:
        raise ValueError('Project directory does not match this skill profile')
    result = {}
    for folder in PROFILE['folders']:
        base = PROJECT_ROOT / safe_name(folder)
        if not base.is_dir() or base.is_symlink() or base.resolve() != base.absolute():
            raise ValueError('Required source folder is missing or linked: ' + folder)
        for parent, directories, names in os.walk(base, followlinks=False):
            directories[:] = [n for n in directories if n.lower() not in BLOCKED]
            for n in directories:
                if (Path(parent) / n).is_symlink():
                    raise ValueError('Source directory contains a link')
            for n in names:
                path = Path(parent) / n
                rel = path.relative_to(PROJECT_ROOT).as_posix()
                try:
                    safe_name(rel)
                except ValueError:
                    continue
                if not stat.S_ISREG(path.lstat().st_mode) or path.resolve() != path.absolute():
                    raise ValueError('Expected regular source file: ' + rel)
                result[rel] = path
    for name in PROFILE['files']:
        path = PROJECT_ROOT / safe_name(name)
        if not path.is_file() or path.is_symlink() or path.resolve() != path.absolute():
            raise ValueError('Required source file is missing or linked: ' + name)
        result[name] = path
    return dict(sorted(result.items()))


def select_files(files, includes):
    if not includes:
        return files
    selected = {}
    for item in includes:
        prefix = safe_name(item.rstrip('/'))
        matches = {n: p for n, p in files.items() if n == prefix or n.startswith(prefix + '/')}
        if not matches:
            raise ValueError('Included source path does not exist: ' + item)
        selected.update(matches)
    return dict(sorted(selected.items()))


def connect():
    import paramiko
    private = Path(os.environ.get('LOCALAPPDATA', str(Path.home() / 'AppData/Local')))
    body = (private / 'CodexPrivate/BaotaServer/credentials.md').read_text(encoding='utf-8-sig')
    fields = {}
    for line in body.splitlines():
        parts = re.split('[:：]', line, maxsplit=1)
        if len(parts) == 2:
            fields[parts[0].lstrip('- ').strip()] = parts[1].strip().strip('`')
    if fields.get('IP') != PROFILE['host']:
        raise ValueError('Private SSH target does not match the delivery CRM profile')
    client = paramiko.SSHClient()
    client.load_host_keys(str(Path.home() / '.ssh/known_hosts'))
    client.set_missing_host_key_policy(paramiko.RejectPolicy())
    client.connect(PROFILE['host'], port=int(fields['SSH 端口']), username=fields['SSH 用户名'],
                   password=fields['SSH 密码'], look_for_keys=False, allow_agent=False,
                   timeout=15, auth_timeout=20, banner_timeout=15)
    return client


PROBE = r'''
import hashlib,json,os,subprocess,sys
from pathlib import Path
p=json.load(sys.stdin);profile=p['profile'];root=Path(profile['rootfs']);app=root/profile['appRoot'].lstrip('/')
assert app.is_dir() and not app.is_symlink() and app.resolve()==app.absolute()
def run(args):return subprocess.check_output(args,universal_newlines=True)
unit={}
for line in run(['systemctl','show',profile['service'],'-p','RootDirectory','-p','WorkingDirectory','-p','User','-p','ExecStart','-p','MainPID','-p','ActiveState']).splitlines():
 k,_,v=line.partition('=');unit[k]=v
assert unit['RootDirectory']==profile['rootfs'] and unit['WorkingDirectory']==profile['appRoot']
assert unit['User'] in [str(profile['uid']),profile['project']]
assert profile['node'] in unit['ExecStart'] and profile['appRoot']+'/server.cjs' in unit['ExecStart']
def allowed(n):
 parts=n.split('/');blocked=set(p['blocked'])
 return bool(n) and not n.startswith('/') and '\\' not in n and ':' not in n and all(x not in ['', '.', '..'] and x.lower() not in blocked for x in parts) and not any(x.lower().startswith('.env') and x!='.env.example' for x in parts) and not n.lower().endswith(('.sqlite','.sqlite3','.db','.pem','.key','.pyc','.log')) and (n in profile['files'] or any(n.startswith(f+'/') for f in profile['folders']))
def digest(path):
 h=hashlib.sha256()
 with path.open('rb') as f:
  for b in iter(lambda:f.read(1048576),b''):h.update(b)
 return h.hexdigest()
control=Path(profile['controlRoot']);manifest=control/'source-manifest.json';prior={};baseline=None
if manifest.is_file():
 doc=json.loads(manifest.read_text());prior=doc.get('files',{});baseline=str(manifest)
else:
 receipt=control/'deployment.json'
 if receipt.is_file():
  doc=json.loads(receipt.read_text());release=doc.get('release','');assert release and all(x.isalnum() or x in '-_.' for x in release)
  initial=control/'staging'/release/'release-manifest.json'
  if initial.is_file():prior=json.loads(initial.read_text()).get('source',{});baseline=str(initial)
assert all(allowed(n) for n in prior)
actual={};unsafe=[]
for n in sorted(set(prior)|set(p['allFiles'])):
 assert allowed(n)
 path=app/n
 if path.is_symlink() or path.resolve()!=path.absolute():unsafe.append(n)
 elif path.is_file():actual[n]=digest(path)
 elif path.exists():unsafe.append(n)
extra={}
for folder in profile['folders']:
 base=app/folder
 if not base.exists():continue
 assert base.is_dir() and not base.is_symlink() and base.resolve()==base.absolute()
 for parent,dirs,names in os.walk(str(base),followlinks=False):
  dirs[:]=[n for n in dirs if n.lower() not in set(p['blocked'])]
  for n in dirs:
   path=Path(parent)/n
   if path.is_symlink():unsafe.append(str(path.relative_to(app)))
  for n in names:
   path=Path(parent)/n;name=str(path.relative_to(app))
   if allowed(name) and name not in prior and name not in p['allLocalNames']:
    if path.is_symlink() or path.resolve()!=path.absolute():unsafe.append(name)
    elif path.is_file():extra[name]=digest(path)
copies={}
for source,target in profile['installedCopies'].items():
 path=Path(target)
 assert not path.is_symlink()
 copies[source]={'target':target,'actualSha256':digest(path) if path.is_file() else None,'expectedSha256':p['allFiles'].get(source),'selected':source in p['files']}
print(json.dumps({'profile':profile['project'],'unit':unit,'baselineManifest':baseline,'priorFiles':prior,'actualFiles':actual,'unsafePaths':sorted(set(unsafe)),'unknownExtraFiles':extra,'installedCopies':copies}))
'''


def compare(files, all_files, full_scope):
    payload = {'profile': PROFILE, 'files': files, 'allFiles': all_files,
               'allLocalNames': list(all_files), 'blocked': sorted(BLOCKED)}
    with connect() as client:
        stdin, out, err = client.exec_command('python3 -c ' + shlex.quote(PROBE), timeout=120)
        stdin.write(json.dumps(payload)); stdin.channel.shutdown_write()
        data = out.read().decode('utf-8', 'replace')
        error = err.read().decode('utf-8', 'replace')
        if out.channel.recv_exit_status():
            raise RuntimeError('Read-only server comparison failed: ' + error[-2000:])
    result = json.loads(data)
    actual = result['actualFiles']
    result.update(equal=[n for n, h in files.items() if actual.get(n) == h],
                  changed=[n for n, h in files.items() if n in actual and actual[n] != h],
                  missing=[n for n in files if n not in actual],
                  observedManagedDrift=sorted(n for n,h in result['priorFiles'].items() if actual.get(n)!=h),
                  unmanagedLocalFiles=sorted(set(actual)-set(result['priorFiles'])),
                  managedMissingLocally=sorted(set(result['priorFiles']) - set(all_files)) if full_scope else [],
                  fullScope=full_scope)
    if result['unsafePaths']:
        raise ValueError('Unsafe server source paths require inspection')
    return result


def output_directory(path):
    path = path.absolute()
    workspace = PROJECT_ROOT.parent.resolve()
    resolved = path.resolve()
    if resolved == workspace or workspace in resolved.parents:
        raise ValueError('Task artifacts must be outside the source workspace')
    if path.exists() and any(path.iterdir()):
        raise ValueError('Choose a new empty output directory')
    path.mkdir(parents=True, exist_ok=True)
    return path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--include', action='append', default=[], help='Project-relative source file or folder; repeatable')
    parser.add_argument('--bundle', action='store_true')
    parser.add_argument('--compare', action='store_true', help='Read actual server hashes; does not deploy')
    args = parser.parse_args()
    all_paths = source_files(); selected = select_files(all_paths, args.include)
    all_files = {n: sha(p) for n, p in all_paths.items()}; files = {n: all_files[n] for n in selected}
    output = output_directory(args.output)
    plan = {'schemaVersion': 1, 'project': PROFILE['project'],
            'release': PROFILE['project'] + '-sync-' + datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ'),
            'publicUrl': PROFILE['publicUrl'], 'scope': 'selected' if args.include else 'full',
            'includes': args.include, 'files': files, 'allFiles': all_files}
    if args.bundle:
        archive = output / 'application.tar.gz'
        with tarfile.open(archive, 'w:gz') as tar:
            for name, path in selected.items():
                tar.add(path, arcname=name, recursive=False)
        if any(sha(p) != files[n] for n, p in selected.items()):
            raise ValueError('Source changed during packaging; create a fresh freeze')
        plan.update(archive='application.tar.gz', archiveSha256=sha(archive))
    (output / 'plan.json').write_text(json.dumps(plan, ensure_ascii=False, indent=2), encoding='utf-8')
    if args.compare:
        result = compare(files, all_files, not args.include)
        (output / 'server-comparison.json').write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
        summary = {k: len(result[k]) for k in ['equal', 'changed', 'missing', 'managedMissingLocally', 'unknownExtraFiles']}
    else:
        summary = {}
    print(json.dumps({'project': PROFILE['project'], 'release': plan['release'], 'files': len(files),
                      'bundle': args.bundle, 'serverCompared': args.compare, **summary}, ensure_ascii=False))


if __name__ == '__main__':
    main()
