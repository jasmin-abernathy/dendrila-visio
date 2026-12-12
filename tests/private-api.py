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
    key=b'12345678901234567890'
    codes=[f'{i:024x}' for i in range(1,11)]
    factor=p/'organizer-mfa.json'
    def install_factor():
        factor.write_text(json.dumps({'key':base64.b64encode(key).decode(),'recovery':[hmac.new(key,('backup:'+c).encode(),hashlib.sha256).hexdigest() for c in codes]}))
        factor.chmod(0o600)
    def check_private(expected):
        db=p/'db.sqlite'
        before=db.read_bytes() if db.exists() else None
        check=subprocess.run(['php',str(ROOT/'public/api.php'),'--check-private'],
              env=dict(os.environ,DENDRILA_VISIO_CONFIG=str(p/'config.php')),capture_output=True,text=True)
        assert check.returncode==expected
        for value in (secret,digest,base64.b64encode(key).decode(),cfg['rate_secret'],str(p),'relay.test.invalid'):
            assert value not in check.stdout+check.stderr
        assert before==(db.read_bytes() if db.exists() else None)
        return check.stdout
    def totp():
        counter=int(time.time())//30
        mac=hmac.new(key,counter.to_bytes(8,'big'),hashlib.sha1).digest()
        at=mac[-1]&15
        return f'{(int.from_bytes(mac[at:at+4],"big")&0x7fffffff)%1000000:06d}'
    def clear_limits():
        with sqlite3.connect(p/'db.sqlite') as db:db.execute('DELETE FROM attempts')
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
        (p/'config.php').chmod(0o600)
        assert '[À corriger] Second facteur' in check_private(1)
        install_factor()
        assert 'désactivé' in check_private(0)
        assert not (p/'db.sqlite').exists()
        factor.unlink()
        fields=dict(name='Host',password=password,confidential=True)
        call('create',503,**fields)
        cfg['confidential_enabled']=True;configure()
        call('create',503,**fields)
        install_factor()
        cfg['private_coturn']=cfg.pop('coturn')
        cfg['turn_provider']='none'
        configure()
        assert 'activé' in check_private(0)
        factor.chmod(0o644)
        assert '[À corriger] Second facteur' in check_private(1)
        assert not call('capabilities')['privateEnabled']
        factor.chmod(0o600)
        cfg['private_coturn']['shared_secret']=''
        configure()
        assert '[À corriger] Paramètres' in check_private(1)
        cfg['private_coturn']['shared_secret']=secret
        configure()
        print('Private CLI preflight: disabled and enabled modes, missing factor, permissions, missing relay, no secrets or database writes OK')
        assert call('capabilities')['mfa']
        call('create',403,**fields)
        call('create',400,**fields,recording=True,otp=codes[0])
        otp=totp()
        host=call('create',**fields,otp=otp)
        call('create',403,**fields,otp=otp)
        clear_limits()
        assert host['confidential'] and host['maxParticipants']==2 and not host['recording']
        assert host['turnStatus']=='ready' and len(host['iceServers'])==1
        ice=host['iceServers'][0]
        assert ice['credential']==base64.b64encode(hmac.new(secret.encode(),ice['username'].encode(),hashlib.sha1).digest()).decode()
        assert secret not in json.dumps(host)
        assert call('lobby',invite=host['invite'])['confidential']
        call('join',409,invite=host['invite'],name='Guest')
        guest=call('join',invite=host['invite'],name='Guest',confidential=True)
        ht,gt=host['token'],guest['token']
        assert guest['iceServers']==[] and guest['turnStatus']=='waiting'
        assert 'iceServers' not in call('poll',token=gt,needRelay=True)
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
        relay=call('poll',token=gt,needRelay=True)
        assert relay['turnStatus']=='ready' and len(relay['iceServers'])==1
        call('renewPrivate',403,token=gt,invite=host['invite'])
        new=call('renewPrivate',token=ht,invite=host['invite'])
        call('poll',401,token=gt)
        call('lobby',404,invite=host['invite'])
        call('renewPrivate',409,token=ht,invite=host['invite'])
        host['invite']=new['invite']
        guest=call('join',invite=new['invite'],name='New guest',confidential=True)
        assert not call('poll',token=guest['token'])['admitted']
        call('leave',token=guest['token'])
        call('join',409,invite=host['invite'],name='Other',confidential=True)
        call('close',token=ht)
        # Planned room: manual sharing only, neutral title and explicit private flag.
        plan=dict(**fields,otp=codes[1],starts=int(time.time())+60,title='secret topic')
        call('schedule',400,**plan,participants=['person@example.invalid'])
        scheduled=call('schedule',**plan)
        assert scheduled['confidential'] and scheduled['title']=='Réunion privée' and not scheduled['invitations']
        call('notify',403,invite=scheduled['invite'],hostKey=scheduled['hostKey'],grant=scheduled['grant'])
        call('start',403,name='Host',confidential=True,invite=scheduled['invite'],hostKey=scheduled['hostKey'])
        call('start',403,name='Host',confidential=True,invite=scheduled['invite'],hostKey=scheduled['hostKey'],otp=codes[1])
        call('start',409,name='Host',grant=scheduled['grant'],invite=scheduled['invite'],hostKey=scheduled['hostKey'])
        host=call('start',name='Host',confidential=True,grant=scheduled['grant'],invite=scheduled['invite'],hostKey=scheduled['hostKey'])
        cfg['confidential_enabled']=False;configure()
        call('poll',401,token=host['token'])
        call('close',token=host['token'])
        clear_limits()
        plan.update(confidential=False,otp=codes[2])
        first=call('schedule',**plan)
        plan['otp']=codes[3]
        second=call('schedule',**plan)
        proof=dict(invite=second['invite'],hostKey=second['hostKey'],grant=second['grant'])
        assert 'grant' not in call('inviteList',**proof)
        with sqlite3.connect(p/'db.sqlite') as db:
            db.execute('UPDATE plan_grants SET expires=0 WHERE invite=?',(hashlib.sha256(second['invite'].encode()).hexdigest(),))
        call('inviteList',403,**proof)
        assert call('inviteList',invite=second['invite'],hostKey=second['hostKey'],otp=codes[9])['grant']
        call('cancelPlan',403,invite=first['invite'],hostKey=first['hostKey'],grant=second['grant'])
        call('cancelPlan',invite=first['invite'],hostKey=first['hostKey'],grant=first['grant'])
        call('lobby',404,invite=first['invite'])
        auth=dict(password=password,name='Host')
        active=call('create',**auth,otp=codes[4])
        assert active['iceServers']==cfg['ice_servers']
        call('revokeAll',403,password=password)
        call('revokeAll',password=password,otp=codes[5])
        call('poll',401,token=active['token'])
        call('lobby',404,invite=second['invite'])
        with sqlite3.connect(p/'db.sqlite') as db:
            reset='d'*64
            config_key=hashlib.sha256(('\n'+digest).encode()).hexdigest()
            db.execute('INSERT INTO organizer_recovery VALUES(?,?,?)',(hashlib.sha256(reset.encode()).hexdigest(),config_key,int(time.time())+600))
        call('resetPassword',403,resetToken=reset,password='test-password-changed')
        call('resetPassword',403,resetToken=reset,password='test-password-changed',otp=codes[5])
        call('resetPassword',resetToken=reset,password='test-password-changed',otp=codes[6])
        call('resetPassword',400,resetToken=reset,password='test-password-changed',otp=codes[7])
        active=call('create',password='test-password-changed',name='Host',otp=codes[7])
        with sqlite3.connect(p/'db.sqlite') as db:db.execute('UPDATE rooms SET expires=0')
        subprocess.run(['php',str(ROOT/'public/api.php'),'--purge'],env=dict(os.environ,DENDRILA_VISIO_CONFIG=str(p/'config.php')),check=True)
        with sqlite3.connect(p/'db.sqlite') as db:
            assert db.execute('SELECT count(*) FROM rooms').fetchone()[0]==0
            assert db.execute('SELECT count(*) FROM mfa_used').fetchone()[0]>=7
            for table in ['confidential_rooms','confidential_plans','confidential_admitted']:
                assert db.execute('SELECT count(*) FROM '+table).fetchone()[0]==0
        clear_limits()
        for i in range(6):call('create',403,password='test-password-changed',name='Host',otp='bad')
        call('create',429,password='test-password-changed',name='Host',otp=codes[8])
        print('MFA, replay, plan isolation, cancellation, rotation, account recovery, emergency revoke, CLI purge, throttle OK')
        print('Private API: opt-in, no fallback, TURN REST, admission, one-use join, recording denial, planned privacy, disable and cascade OK')
    finally:
        server.terminate();server.wait(timeout=5)
