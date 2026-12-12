"""Private mode API checks, no real TURN network is required for this suite."""
import hashlib, hmac, base64, json, os, pathlib, socket, sqlite3, subprocess, tempfile, time, urllib.error, urllib.request
ROOT=pathlib.Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory() as d:
    p=pathlib.Path(d)
    with socket.socket() as sock:
        sock.bind(('127.0.0.1',0)); port=sock.getsockname()[1]
    url=f'http://127.0.0.1:{port}'
    # Emulate an HTTPS reverse proxy with its configured Origin; never deploy this test server.
    origin='https://visio.test.invalid'
    password='private-test-password'
    secret='private-test-secret-000000000000000000000000'
    digest=subprocess.check_output(['php','-r','echo password_hash($argv[1],PASSWORD_DEFAULT);',password],text=True)
    cfg=dict(origin=origin,password_hash=digest,rate_secret='test-only-secret',database=str(p/'db.sqlite'),ice_servers=[{'urls':'stun:ignored.invalid'}],turn_provider='coturn',coturn={'urls':['turn:relay.test.invalid:3478'],'shared_secret':secret})
    def configure():
        value=subprocess.check_output(['php','-r','echo var_export(json_decode($argv[1],true),true);',json.dumps(cfg)],text=True)
        (p/'config.php').write_text('<?php return '+value+';')
    configure()
    server=subprocess.Popen(['php','-S',f'127.0.0.1:{port}','-t',str(ROOT/'public'),str(ROOT/'tests/router.php')],env=dict(os.environ,DENDRILA_VISIO_CONFIG=str(p/'config.php')),stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    def call(action,status=200,token=None,**fields):
        headers={'Content-Type':'application/json','Origin':origin}
        if token:headers['Authorization']='Bearer '+token
        req=urllib.request.Request(url+'/api',data=json.dumps(dict(action=action,**fields)).encode(),headers=headers)
        try:
            with urllib.request.urlopen(req,timeout=5) as r:code,body=r.status,json.load(r)
        except urllib.error.HTTPError as e:code,body=e.code,json.load(e)
        assert code==status,(action,status,code,body)
        return body
    try:
        for _ in range(50):
            try:urllib.request.urlopen(url,timeout=1).close();break
            except OSError:time.sleep(.1)
        else:raise RuntimeError('PHP did not start')
        fields=dict(name='Host',password=password,confidential=True)
        call('create',503,**fields)
        cfg['confidential_enabled']=True;configure()
        call('create',400,**fields,recording=True)
        host=call('create',**fields)
        assert host['confidential'] and host['maxParticipants']==2 and not host['recording']
        assert host['turnStatus']=='ready' and len(host['iceServers'])==1
        ice=host['iceServers'][0]
        assert ice['credential']==base64.b64encode(hmac.new(secret.encode(),ice['username'].encode(),hashlib.sha1).digest()).decode()
        assert secret not in json.dumps(host)
        assert call('lobby',invite=host['invite'])['confidential']
        call('join',409,invite=host['invite'],name='Guest')
        guest=call('join',invite=host['invite'],name='Guest',confidential=True)
        ht,gt=host['token'],guest['token']
        assert guest['confidential'] and guest['maxParticipants']==2
        g=call('poll',token=gt);h=call('poll',token=ht)
        assert not g['admitted'] and len(g['peers'])==1 and not g['signals']
        assert h['waiting']==[{'id':guest['peer'],'name':'Guest'}] and len(h['peers'])==1
        call('join',409,invite=host['invite'],name='Other',confidential=True)
        call('signal',403,token=gt,to=host['peer'],kind='offer',payload={'type':'offer','sdp':'v=0'})
        call('signal',403,token=ht,to=guest['peer'],kind='offer',payload={'type':'offer','sdp':'v=0'})
        call('admit',403,token=gt,peer=guest['peer'])
        call('admit',token=ht,peer=guest['peer'])
        assert len(call('poll',token=gt)['peers'])==2 and call('poll',token=gt)['admitted']
        call('record',403,token=gt,active=True)
        call('record',403,token=ht,active=True)
        call('leave',token=gt)
        call('join',409,invite=host['invite'],name='Other',confidential=True)
        call('close',token=ht)
        # Planned room: manual sharing only, neutral title and explicit private flag.
        plan=dict(**fields,starts=int(time.time())+60,title='secret topic')
        call('schedule',400,**plan,participants=['person@example.invalid'])
        scheduled=call('schedule',**plan)
        assert scheduled['confidential'] and scheduled['title']=='Réunion privée' and not scheduled['invitations']
        call('notify',403,invite=scheduled['invite'],hostKey=scheduled['hostKey'])
        call('start',409,name='Host',invite=scheduled['invite'],hostKey=scheduled['hostKey'])
        host=call('start',name='Host',confidential=True,invite=scheduled['invite'],hostKey=scheduled['hostKey'])
        cfg['confidential_enabled']=False;configure()
        call('poll',401,token=host['token'])
        call('close',token=host['token'])
        with sqlite3.connect(p/'db.sqlite') as db:
            for table in ['confidential_rooms','confidential_plans','confidential_admitted']:
                assert db.execute('SELECT count(*) FROM '+table).fetchone()[0]==0
        print('Private API: opt-in, no fallback, TURN REST, admission, one-use join, recording denial, planned privacy, disable and cascade OK')
    finally:
        server.terminate();server.wait(timeout=5)
