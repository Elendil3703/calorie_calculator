# 生成 bench/<名字>/：某个版本的网页 + 假后端。用法：python3 make.py <git 版本或 . > <名字>
import subprocess, sys, pathlib, re
rev, name = sys.argv[1:3]
here = pathlib.Path(__file__).resolve().parent; root = here.parent
out = here / 'out' / name; out.mkdir(parents=True, exist_ok=True)
for f in ['index.html', 'app.js', 'style.css', 'pig.js', 'pig.png', 'pig2.png']:
    b = (root / f).read_bytes() if rev == '.' else subprocess.check_output(['git', 'show', f'{rev}:{f}'], cwd=root)
    if f == 'index.html':
        s = b.decode()
        s = re.sub(r'<script src="https://cdn[^"]+"></script>', '<script src="fake-sdk.js"></script><script src="bench.js"></script>', s)
        s = re.sub(r"fetch\('https://exir.*?keepalive: true,\s*\}\)", 'Promise.resolve()', s, flags=re.S)
        s = re.sub(r'<link rel="preconnect"[^>]*>', '', s)
        b = s.encode()
    (out / f).write_bytes(b)
(out / 'bench.js').write_bytes((here / 'bench.js').read_bytes()); (out / 'fake-sdk.js').write_bytes((here / 'fake-sdk.js').read_bytes())
