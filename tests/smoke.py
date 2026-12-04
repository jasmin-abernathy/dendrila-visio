import json, os, pathlib, socket, subprocess, tempfile, time, urllib.error, urllib.request
ROOT=pathlib.Path(__file__).resolve().parents[1]
def free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1',0))
        return s.getsockname()[1]
with tempfile.TemporaryDirectory() as d:
    p=pathlib.Path(d)
    port=free_port()
    origin=f'http://127.0.0.1:{port}'
    pwd='smoke-only-password'
    ph=subprocess.check_output(['php','-r','echo password_hash($argv[1],PASSWORD_DEFAULT);',pwd],text=True)
    (p/'config.php').write_text('<?php return '+subprocess.check_output(['php','-r','echo var_export(json_decode($argv[1],true),true);',json.dumps({'origin':origin,'password_hash':ph,'rate_secret':'test-only-secret','database':str(p/'test.sqlite'),'ice_servers':[]})],text=True)+';')
    env=dict(os.environ,DENDRILA_VISIO_CONFIG=str(p/'config.php'))
    server=subprocess.Popen(['php','-S',f'127.0.0.1:{port}','-t',str(ROOT/'public'),str(ROOT/'tests/router.php')],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    def call(action, expected=200, token=None, extra_headers=None, **fields):
        headers={'Content-Type':'application/json','Origin':origin}
        if token: headers['Authorization']='Bearer '+token
        if extra_headers: headers.update(extra_headers)
        req=urllib.request.Request(origin+'/api',data=json.dumps(dict(action=action,**fields)).encode(),headers=headers)
        try:
            with urllib.request.urlopen(req,timeout=5) as r: code=r.status; body=json.load(r)
        except urllib.error.HTTPError as e: code=e.code; body=json.load(e)
        assert code==expected,(action,code,expected,body)
        return body
    try:
        for i in range(50):
            try:
                with urllib.request.urlopen(origin,timeout=1) as r:
                    assert b'Dendrila Visio' in r.read(); break
            except OSError: time.sleep(.1)
        else: raise RuntimeError('PHP did not start')
        try:
            urllib.request.urlopen(origin+'/api',timeout=5)
            raise AssertionError('Anonymous GET unexpectedly succeeded')
        except urllib.error.HTTPError as e:
            assert e.code==405 and isinstance(json.load(e),dict)
        call('create',403,name='Host',password='wrong')
        call('create',403,name='Host',password=pwd,extra_headers={'Origin':'https://other.invalid'})
        h=call('create',name='Host',password=pwd)
        assert len(h['invite'])==64 and h['host']
        assert h['iceServers']==[] and 'turnStatus' not in h
        call('poll',401)
        call('join',404,name='Invalid',invite='a'*64)
        # An invalid opt-in must not contact a provider or break joining.
        turnfile=p/'cloudflare-turn.json'
        turnfile.write_text(json.dumps({'key_id':'invalid','secret':'test-invalid-secret'}))
        turnfile.chmod(0o600)
        g=call('join',name='Guest',invite=h['invite'])
        assert not g['host'] and g['turnStatus']=='unavailable' and g['iceServers']==[]
        assert 'test-invalid-secret' not in json.dumps(g)
        turnfile.unlink()
        poll=call('poll',token=h['token'])
        assert len(poll['peers'])==2 and 'iceServers' not in poll and 'turnStatus' not in poll
        call('close',403,token=g['token'])
        h2=call('create',name='Other',password=pwd)
        call('hand',401,raised=True)
        call('hand',400,token=g['token'],raised=1)
        assert call('hand',token=g['token'],raised=True)['hands']==[g['peer']]
        assert call('hand',token=h['token'],raised=True)['hands']==[g['peer'],h['peer']]
        assert call('hand',token=g['token'],raised=True)['hands']==[g['peer'],h['peer']]
        assert call('poll',token=h2['token'])['hands']==[]
        assert call('hand',token=h2['token'],raised=True,peer=g['peer'])['hands']==[h2['peer']]
        assert call('poll',token=h['token'])['hands']==[g['peer'],h['peer']]
        assert call('hand',token=g['token'],raised=False)['hands']==[h['peer']]
        assert call('hand',token=g['token'],raised=True)['hands']==[h['peer'],g['peer']]
        call('signal',404,token=g['token'],to=h2['peer'],kind='offer',payload={'type':'offer','sdp':'v=0'})
        call('signal',400,token=g['token'],to=h['peer'],kind='offer',payload={'type':'answer','sdp':'v=0'})
        call('signal',token=g['token'],to=h['peer'],kind='offer',payload={'type':'offer','sdp':'v=0'})
        signals=call('poll',token=h['token'])['signals']; assert len(signals)==1
        assert signals[0]['src']==g['peer']
        assert call('poll',token=h['token'])['signals']==signals
        assert call('poll',token=h['token'],ack=signals[0]['id'])['signals']==[]
        assert call('poll',token=h2['token'])['signals']==[]
        a=call('join',name='Third',invite=h['invite'])
        b=call('join',name='Fourth',invite=h['invite'])
        call('join',409,name='Fifth',invite=h['invite'])
        assert call('poll',token=a['token'])['hands']==[h['peer'],g['peer']]
        assert call('hand',token=a['token'],raised=True)['hands']==[h['peer'],g['peer'],a['peer']]
        new=call('join',name='Guest reloaded',invite=h['invite'],previous=g['token'])
        call('poll',401,token=g['token'])
        assert len(call('poll',token=new['token'])['peers'])==4
        assert call('poll',token=new['token'])['hands']==[h['peer'],a['peer']]
        call('leave',token=a['token'])
        assert len(call('poll',token=new['token'])['peers'])==3
        assert call('poll',token=new['token'])['hands']==[h['peer']]
        call('close',token=h['token'])
        call('poll',401,token=new['token'])
        call('join',404,name='Late',invite=h['invite'])
        call('close',token=h2['token'])
        for target in ['/private/config.php','/.git/config','/test.sqlite']:
            try:
                urllib.request.urlopen(origin+target,timeout=3)
                raise AssertionError('Private file accessible: '+target)
            except urllib.error.HTTPError as e:
                assert e.code==404
        print('HTTP smoke: access, invitations, isolation, signal ACK, authenticated hand queue ordering/isolation/rejoin/leave, capacity, reload, close, private files OK')
    finally:
        server.terminate()
        server.wait(timeout=5)
