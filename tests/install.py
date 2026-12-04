import json, pathlib, subprocess, tempfile, stat
ROOT=pathlib.Path(__file__).resolve().parents[1]
def setup(base,name,answers=None,ok=True):
    path=base/name
    args=['php',str(ROOT/'tools/install.php'),str(path),'https://visio.example.invalid']
    if answers is not None:args+=['--interactive']
    r=subprocess.run(args,input=answers,text=True,capture_output=True)
    assert (r.returncode==0)==ok,(name,r.returncode,r.stdout,r.stderr)
    return path,r
def read(path):
    assert stat.S_IMODE(path.stat().st_mode)==0o600
    return json.loads(subprocess.check_output(['php','-r','echo json_encode(require $argv[1]);',str(path)],text=True))
with tempfile.TemporaryDirectory() as d:
    base=pathlib.Path(d)
    p,_=setup(base,'default')
    assert read(p/'config.php')['max_participants']==4
    old=(p/'config.php').read_bytes()
    setup(base,'default','')
    assert (p/'config.php').read_bytes()==old
    p,_=setup(base,'local','1\n4\n')
    assert read(p/'config.php')['turn_provider']=='none'
    p,_=setup(base,'stun','2\n6\nstun:stun.example.invalid:3478\n')
    assert read(p/'config.php')['max_participants']==6
    secret='example-test-only-01234567890123456789'
    p,r=setup(base,'coturn','3\n8\nstun:turn.example.invalid:3478\nturn:turn.example.invalid:3478?transport=udp\n'+secret+'\n')
    assert read(p/'config.php')['coturn']['shared_secret']==secret
    assert secret not in r.stdout+r.stderr
    p,_=setup(base,'custom','4\n4\n\nturn:turn.example.invalid:3478\nexample\nexample-password\n')
    assert read(p/'config.php')['ice_servers'][0]['username']=='example'
    if subprocess.check_output(['php','-r','echo extension_loaded("curl")?"yes":"no";'],text=True)=='yes':
        p,r=setup(base,'cloudflare','5\n4\nyes\n'+'a'*32+'\n'+secret+'\n')
        assert read(p/'config.php')['turn_provider']=='cloudflare'
        assert json.loads((p/'cloudflare-turn.json').read_text())['secret']==secret
        assert stat.S_IMODE((p/'cloudflare-turn.json').stat().st_mode)==0o600
        assert secret not in r.stdout+r.stderr
    p,_=setup(base,'invalid','3\n9\n',False)
    assert not (p/'config.php').exists()
    p,_=setup(base,'invalid-url','2\n4\nhttps://not-ice.invalid\n',False)
    assert not (p/'config.php').exists()
print('Installer: five opt-in modes, safe defaults, bounded capacity, secret permissions, no overwrite and validation OK')
