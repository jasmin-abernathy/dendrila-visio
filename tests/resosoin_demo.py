import json, os, pathlib, socket, sqlite3, subprocess, tempfile, time, urllib.error, urllib.request
ROOT=pathlib.Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory() as d:
    p=pathlib.Path(d)
    with socket.socket() as s:
        s.bind(('127.0.0.1',0))
        port=s.getsockname()[1]
    origin=f'http://127.0.0.1:{port}'
    pwd='demo-test-password'
    ph=subprocess.check_output(['php','-r','echo password_hash($argv[1],PASSWORD_DEFAULT);',pwd],text=True)
    db=p/'resosoin-demo.sqlite'
    cfg={'origin':origin,'mode':'resosoin-demo','password_hash':ph,'rate_secret':'test-only-secret','database':str(db),'ice_servers':[]}
    config=p/'config.php'
    config.write_text('<?php return '+subprocess.check_output(['php','-r','echo var_export(json_decode($argv[1],true),true);',json.dumps(cfg)],text=True)+';')
    server=subprocess.Popen(['php','-S',f'127.0.0.1:{port}','-t',str(ROOT/'public'),str(ROOT/'tests/router.php')],env=dict(os.environ,DENDRILA_VISIO_CONFIG=str(config)),stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    def call(action, expected=200, token=None, **fields):
        headers={'Content-Type':'application/json','Origin':origin}
        if token: headers['Authorization']='Bearer '+token
        req=urllib.request.Request(origin+'/api',data=json.dumps(dict(action=action,**fields)).encode(),headers=headers)
        try:
            with urllib.request.urlopen(req,timeout=5) as r: code=r.status; body=json.load(r)
        except urllib.error.HTTPError as e: code=e.code; body=json.load(e)
        assert code==expected,(action,code,expected,body)
        return body
    try:
        for i in range(50):
            try:
                with urllib.request.urlopen(origin,timeout=1): break
            except OSError: time.sleep(.1)
        else: raise RuntimeError('PHP did not start')
        assert call('profile')['mode']=='resosoin-demo'
        call('create',400,password=pwd)
        h=call('create',password=pwd,name='ignored-test-name',demoAcknowledged=True)
        assert 0<h['expires']-time.time()<=1800
        old=h['invite']
        invite=call('invite',token=h['token'])['invite']
        call('join',404,invite=old,demoAcknowledged=True)
        call('join',400,invite=invite)
        g=call('join',invite=invite,name='ignored-guest-name',demoAcknowledged=True)
        assert g['waiting'] and 'invite' not in g
        call('join',404,invite=invite,demoAcknowledged=True)
        pending=call('poll',token=h['token'])
        assert len(pending['peers'])==1 and pending['peers'][0]['name']=='Praticien fictif'
        assert pending['pending']==[{'id':g['peer'],'name':'Patient fictif'}]
        data=call('poll',token=g['token'])
        assert data['waiting'] and not data['peers'] and not data['signals']
        call('signal',403,token=g['token'],to=h['peer'],kind='offer',payload={'type':'offer','sdp':'v=0'})
        call('signal',403,token=h['token'],to=g['peer'],kind='offer',payload={'type':'offer','sdp':'v=0'})
        call('admit',403,token=g['token'],peer=g['peer'])
        call('invite',409,token=h['token'])
        h2=call('create',password=pwd,demoAcknowledged=True)
        call('admit',404,token=h2['token'],peer=g['peer'])
        call('admit',token=h['token'],peer=g['peer'])
        data=call('poll',token=g['token'])
        assert not data['waiting'] and len(data['peers'])==2
        call('signal',token=g['token'],to=h['peer'],kind='offer',payload={'type':'offer','sdp':'v=0'})
        assert len(call('poll',token=h['token'])['signals'])==1
        call('signal',token=g['token'],to=h['peer'],kind='restart',payload={})
        assert any(s['kind']=='restart' for s in call('poll',token=h['token'])['signals'])
        call('leave',token=g['token'])
        invite=call('invite',token=h['token'])['invite']
        g2=call('join',invite=invite,demoAcknowledged=True)
        call('reject',token=h['token'],peer=g2['peer'])
        call('poll',401,token=g2['token'])
        invite=call('invite',token=h['token'])['invite']
        with sqlite3.connect(db) as c:
            c.execute('UPDATE demo_tickets SET expires=0 WHERE room=?',(h['room'],))
        call('join',404,invite=invite,demoAcknowledged=True)
        invite=call('invite',token=h['token'])['invite']
        g3=call('join',invite=invite,demoAcknowledged=True)
        call('leave',token=h['token'])
        call('poll',401,token=g3['token'])
        with sqlite3.connect(db) as c:
            c.execute('UPDATE peers SET seen=0 WHERE room=?',(h2['room'],))
        subprocess.check_call(['php',str(ROOT/'tools/purge-resosoin-demo.php'),str(config)])
        with sqlite3.connect(db) as c:
            assert c.execute('SELECT COUNT(*) FROM rooms').fetchone()[0]==0
            assert c.execute('SELECT COUNT(*) FROM peers').fetchone()[0]==0
            assert c.execute('SELECT COUNT(*) FROM signals').fetchone()[0]==0
        print('RésoSoin demo: isolated profile, invitation consumption/expiry, waiting, admission, cross-room denial, aliases, host closure, CLI purge OK')
    finally:
        server.terminate()
        server.wait(timeout=5)
