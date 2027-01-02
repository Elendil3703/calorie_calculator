import json, subprocess, sys, time, urllib.request as u
name = sys.argv[1]; js = sys.argv[2] if len(sys.argv) > 2 else 'return await runBench(5)'
p = subprocess.Popen(['xvfb-run','-a','WebKitWebDriver','--port=4455'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); time.sleep(2)
op = u.build_opener(u.ProxyHandler({}))
def rq(m, path, body=None):
    r = u.Request('http://127.0.0.1:4455'+path, method=m, data=json.dumps(body).encode() if body is not None else None, headers={'Content-Type':'application/json'})
    try: return json.load(op.open(r, timeout=400))['value']
    except u.HTTPError as e: print(e.read().decode()[:600]); raise
try:
    s = rq('POST','/session',{'capabilities':{'alwaysMatch':{'webkitgtk:browserOptions':{'binary':'/usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/MiniBrowser','args':['--automation']}}}})['sessionId']
    rq('POST',f'/session/{s}/timeouts',{'script':300000})
    rq('POST',f'/session/{s}/window/rect',{'width':393,'height':852})
    rq('POST',f'/session/{s}/url',{'url':f'http://localhost:8123/{name}/index.html'})
    r = rq('POST',f'/session/{s}/execute/async',{'script':'const cb=arguments[0];(async()=>{'+js+'})().then(cb,e=>cb("ERR "+e.stack))','args':[]})
    if isinstance(r, dict) and all(isinstance(v, dict) for v in r.values()):
        for k, v in r.items(): print(k.ljust(14), v)
    else: print(json.dumps(r, ensure_ascii=False, indent=1))
    rq('DELETE',f'/session/{s}')
finally: p.terminate(); subprocess.run(['pkill','-P',str(p.pid)])
