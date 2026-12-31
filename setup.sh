#!/usr/bin/env bash
# magpie-x 一条命令全包：安装插件 + 注册 MCP + 从 Chrome 自动登录
set -e
cd ~
[ -d magpie-x ] && (cd magpie-x && git pull -q) || git clone -q https://github.com/salem-2007/magpie-x
cd magpie-x && ./install.sh
magpie library mcp agents x codex || true
echo "重启 magpie 后打开「X」页面一次，再回终端按回车完成自动登录…"
read -r _
python3 - <<'PY'
import subprocess, sqlite3, shutil, glob, hashlib, os, tempfile, json, urllib.request
pw = subprocess.check_output(['security','find-generic-password','-w','-s','Chrome Safe Storage']).strip()
key = hashlib.pbkdf2_hmac('sha1', pw, b'saltysalt', 1003, 16)
vals = {}
for db in glob.glob(os.path.expanduser('~/Library/Application Support/Google/Chrome/*/Cookies')):
    tmp = tempfile.mktemp(); shutil.copy(db, tmp)
    try:
        rows = sqlite3.connect(tmp).execute(
            "SELECT name, encrypted_value FROM cookies WHERE host_key LIKE '%x.com' AND name IN ('auth_token','ct0')").fetchall()
    except Exception:
        continue
    for name, enc in rows:
        if enc[:3] == b'v10':
            vals[name] = subprocess.check_output(
                ['openssl','enc','-d','-aes-128-cbc','-K',key.hex(),'-iv','20'*16], input=enc[3:]).decode()
assert vals.get('auth_token') and vals.get('ct0'), '没找到 X 登录 Cookie，先在 Chrome 登录 x.com'
req = urllib.request.Request('http://127.0.0.1:34772/api/credentials',
    data=json.dumps(vals).encode(), headers={'content-type':'text/plain'})
print('登录成功:', urllib.request.urlopen(req).read().decode())
PY
echo "完成。重启 agent 即可用 X 工具。"
