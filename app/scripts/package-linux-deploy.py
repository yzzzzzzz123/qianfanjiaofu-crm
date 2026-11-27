#!/usr/bin/env python3
"""Build an explicit-whitelist Linux read-only deployment handoff ZIP."""
import hashlib
import argparse
import datetime
import json
import re
import zipfile
from pathlib import Path


def build(bundle_date):
    parsed_date = datetime.date.fromisoformat(bundle_date)
    stamp = parsed_date.strftime('%Y%m%d')
    root = Path(__file__).resolve().parents[1]
    output = root / ('artifacts/交付管理系统_联调调整版_Linux宝塔Docker部署包_' + stamp + '.zip')
    if output.exists():
        raise SystemExit('输出已存在；请保留原包，另行确定新版本文件名。')
    entries = {}

    def add(path, destination=None):
        if path.is_symlink():
            raise ValueError('部署包拒绝符号链接：' + str(path))
        name = destination or path.relative_to(root).as_posix()
        if name in entries:
            raise ValueError('重复文件：' + name)
        entries[name] = path.read_bytes()

    for name in ['app.js', 'server.js', 'package.json', 'README.md', 'PRODUCT.md',
                 'DESIGN.md', '.env.example', '.gitignore', '.dockerignore']:
        add(root / name)
    filters = {
        'lib': lambda p: p.suffix == '.js',
        'public': lambda p: p.suffix in {'.js', '.css', '.html', '.woff2', '.ico', '.txt', '.md'},
        'config': lambda p: p.suffix == '.json',
        'scripts': lambda p: p.suffix in {'.js', '.py', '.sh'},
        'tests': lambda p: p.suffix in {'.js', '.py'},
        'docs': lambda p: p.suffix == '.md',
        'pmsync': lambda p: p.suffix == '.py' or p.name == 'config.example.json',
        'deploy': lambda p: p.name == 'Dockerfile' or p.suffix in {'.yaml', '.example', '.conf', '.txt'},
    }
    for directory, accept in filters.items():
        for path in sorted((root / directory).rglob('*')):
            if any(part in {'.DS_Store', '__pycache__', 'node_modules'} for part in path.parts):
                continue
            if path.is_symlink():
                raise ValueError('部署包拒绝符号链接：' + str(path))
            if path.is_file() and accept(path):
                add(path)

    first_read = '''交付管理系统 · Linux/宝塔/Docker 只读联调部署交接包
日期：__BUNDLE_DATE__（北京时间）

请先阅读 deploy/README.txt，按其中步骤操作，完成后填写 deploy/部署回执.txt。
联调代码核对、已合并调整及已有服务器升级注意事项见 deploy/联调调整与升级说明.txt。
deploy/ 包含 Dockerfile、Compose、两份配置示例、专用站点反向代理参考和操作说明。
scripts/server-readonly-check.sh 是共享服务器只读检查脚本。
根目录及 lib/public/config 等是当前源码，入口 app.js；tests/ 是自动化用例。
reference/ 中的单文件 HTML 只供离线看界面，全部是虚构数据，不能当正式服务部署。

本包默认 MODE=production、READ_ONLY=true、DEV_LOGIN=false、LEGACY_SYNC_ENABLED=false。
需要部署人员先核定共享主机余量，填写 CPU/内存/专用端口和数据目录；缺失这些值不能启动。
密钥和授权由使用方在服务器本机配置，包内没有 .env、真实业务数据、个人授权或客户快照。

本次目标是部署只读联调环境。7 张补充表的完整云端读写、个人听记表同步、真实身份及写入/旧表回写验收尚未全部完成。
不要把能打开网页或容器健康检查通过当作正式可写上线验收。
请勿覆盖公共宝塔/Nginx配置，勿升级或重启共享 Docker，勿修改/清理任何客户服务。

本地验证结果见 verification/，文件完整性见 MANIFEST.json 和 ZIP 同名 .sha256。
构建机器没有 Docker，镜像构建、容器运行和目标服务器验证仍由部署人员完成。
'''.replace('__BUNDLE_DATE__', bundle_date)
    entries['00_部署人员先读.txt'] = first_read.encode('utf-8')
    html = root / 'artifacts/交付项目管理_离线演示_2026-10-22.html'
    if html.exists():
        add(html, 'reference/交付项目管理_离线演示_2026-10-22.html')
    verification_dir = root / ('artifacts/Linux部署包检查_' + stamp)
    verification = verification_dir / 'verification.json'
    if not verification.exists():
        raise SystemExit('请先生成当前部署包的验证报告。')
    add(verification, 'verification/verification.json')
    for name in ['integration-adjustments.json', 'integration-labels.diff']:
        path = verification_dir / name
        if path.exists():
            add(path, 'verification/' + name)
    tests_log = verification_dir / 'node-tests.log'
    if tests_log.exists():
        add(tests_log, 'verification/node-tests.log')
    for name in entries:
        if re.search(r'(^|/)(\.private|data|node_modules|\.git)(/|$)', name):
            raise ValueError('禁止路径：' + name)
        if name.endswith(('/runtime.env', '/site.env')) or name == '.env':
            raise ValueError('禁止运行凭据：' + name)
    manifest = {'created': bundle_date, 'applicationVersion': json.loads((root / 'package.json').read_text())['version'],
                'deploymentTarget': 'Linux/BaoTa/Docker read-only integration',
                'files': {name: {'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}
                          for name, data in sorted(entries.items())}}
    entries['MANIFEST.json'] = (json.dumps(manifest, ensure_ascii=False, indent=2) + '\n').encode('utf-8')
    output.parent.mkdir(parents=True, exist_ok=True)
    prefix = 'delivery-pm-integration-ro-' + stamp + '/'
    with zipfile.ZipFile(output, 'w', zipfile.ZIP_DEFLATED) as archive:
        for name, data in sorted(entries.items()):
            info = zipfile.ZipInfo(prefix + name, (parsed_date.year, parsed_date.month, parsed_date.day, 12, 0, 0))
            info.external_attr = ((0o100755 if name.endswith('.sh') else 0o100644) << 16)
            archive.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED)
    with zipfile.ZipFile(output) as archive:
        if archive.testzip() is not None:
            raise ValueError('ZIP 完整性验证失败')
        for name, meta in manifest['files'].items():
            data = archive.read(prefix + name)
            if hashlib.sha256(data).hexdigest() != meta['sha256']:
                raise ValueError('文件校验失败：' + name)
    digest = hashlib.sha256(output.read_bytes()).hexdigest()
    output.with_name(output.name + '.sha256').write_text(digest + '  ' + output.name + '\n', encoding='utf-8')
    print(json.dumps({'zip': str(output), 'files': len(entries), 'bytes': output.stat().st_size,
                      'sha256': digest, 'integrity': 'passed'}, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--date', required=True, help='Explicit bundle date, YYYY-MM-DD; existing bundles are never overwritten.')
    build(parser.parse_args().date)
