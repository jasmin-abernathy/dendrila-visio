"""Isolated organizer pairing / revocation regression tests; no real credentials."""
import hashlib, json, os, pathlib, re, socket, sqlite3, subprocess, tempfile, time, urllib.error, urllib.request
ROOT=pathlib.Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory() as d:
    root=pathlib.Path(d)
    with socket.socket() as sock:
        sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
    origin=f'http://127.0.0.1:{port}'
    password='test-only-É!pass 123';identifier='test@example.invalid'
    database=root/'pairing.sqlite';config=root/'config.php'
    def configure(pw):
        cfg={'origin':origin,'organizer_identifier':identifier,'password_hash':subprocess.check_output(['php','-r','echo password_hash($argv[1],PASSWORD_DEFAULT);',pw],text=True),'rate_secret':'local-only','database':str(database),'ice_servers':[]}
        config.write_text('<?php return '+subprocess.check_output(['php','-r','echo var_export(json_decode($argv[1],true),true);',json.dumps(cfg)],text=True)+';')
    configure(password)
    proc=subprocess.Popen(['php','-S',f'127.0.0.1:{port}','-t',str(ROOT/'public'),str(ROOT/'tests/router.php')],env=dict(os.environ,DENDRILA_VISIO_CONFIG=str(config)),stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    def api(action,status=200,extra_headers=None,token=None,**fields):
        headers={'Origin':origin,'Content-Type':'application/json'}
        if token:headers['Authorization']='Bearer '+token
        if extra_headers:headers.update(extra_headers)
        request=urllib.request.Request(origin+'/api',data=json.dumps(dict(action=action,**fields)).encode(),headers=headers)
        try:
            with urllib.request.urlopen(request,timeout=5) as response: result=json.load(response);actual=response.status
        except urllib.error.HTTPError as error: result=json.load(error);actual=error.code
        assert actual==status,(action,actual,status,result)
        return result
    def reset_attempts():
        with sqlite3.connect(database) as db:db.execute('DELETE FROM attempts')
    try:
        for _ in range(60):
            try:
                urllib.request.urlopen(origin,timeout=1).close();break
            except OSError:time.sleep(.1)
        else:raise RuntimeError('server unavailable')
        auth=dict(identifier=identifier,password=password)
        # Management is a real, isolated session; direct password submission to pair endpoints is rejected.
        api('pairCreate',401,**auth)
        api('organizerLogin',403,identifier=identifier,password='wrong')
        api('organizerLogin',403,**auth,extra_headers={'Origin':'https://wrong.invalid'})
        login=api('organizerLogin',**auth);management=login['managementToken'];assert login['expiresIn']==1800
        with sqlite3.connect(database) as db:
            assert db.execute('SELECT hash FROM organizer_management').fetchone()[0]==hashlib.sha256(management.encode()).hexdigest()
        assert re.fullmatch('[a-f0-9]{64}',management)
        first=api('pairCreate',token=management);assert re.fullmatch(r'(?:[A-F0-9]{4}-){3}[A-F0-9]{4}',first['code'])
        second=api('pairCreate',token=management);assert first['code']!=second['code']
        api('pairRedeem',403,code=first['code'],label='Old')
        normalized=second['code'].replace('-','')
        with sqlite3.connect(database) as db:
            assert db.execute('SELECT hash FROM organizer_pair_codes').fetchone()[0]==hashlib.sha256(normalized.encode()).hexdigest()
        paired=api('pairRedeem',code=second['code'].lower(),label='Téléphone test')
        device=paired['deviceToken'];device_id=paired['deviceId']
        assert re.fullmatch('[a-f0-9]{64}',device) and re.fullmatch('[a-f0-9]{32}',device_id)
        with sqlite3.connect(database) as db:
            assert db.execute('SELECT hash FROM organizer_devices').fetchone()[0]==hashlib.sha256(device.encode()).hexdigest()
            assert db.execute('SELECT count(*) FROM organizer_pair_codes').fetchone()[0]==0
        api('pairRedeem',403,code=second['code'],label='Replay')
        listed=api('pairList',token=management)
        assert listed['devices'][0]['id']==device_id and listed['devices'][0]['label']=='Téléphone test' and device not in json.dumps(listed)
        api('pairCreate',401,token=device)
        api('organizerLogin',403,deviceToken=device)
        api('create',403,deviceToken=management,name='Not a device')
        room=api('create',deviceToken=device,name='Paired',recording=False);assert room['host']
        api('close',token=room['token'])
        planned=api('schedule',deviceToken=device,name='Paired',title='Test',starts=int(time.time())+3600,recording=False);assert planned['hostKey']
        reset_attempts()
        api('pairRevoke',401,token=device,deviceId=device_id)
        api('pairRevoke',token=management,deviceId=device_id)
        api('create',403,deviceToken=device,name='Revoked')
        assert api('pairList',token=management)['devices']==[]
        expired=api('pairCreate',token=management)
        with sqlite3.connect(database) as db:db.execute('UPDATE organizer_pair_codes SET expires=0')
        api('pairRedeem',403,code=expired['code'],label='Expired')
        pending=api('pairCreate',token=management)
        p2=api('pairRedeem',code=pending['code'],label='Second phone')
        api('organizerLogout',token=management)
        api('pairList',401,token=management)
        management=api('organizerLogin',**auth)['managementToken']
        with sqlite3.connect(database) as db:db.execute('UPDATE organizer_management SET expires=0')
        api('pairCreate',401,token=management)
        management=api('organizerLogin',**auth)['managementToken']
        pending=api('pairCreate',token=management)
        configure('new-test-only-password')
        reset_attempts()
        api('create',403,deviceToken=p2['deviceToken'],name='Old device')
        api('pairRedeem',403,code=pending['code'],label='Old code')
        api('pairList',401,token=management)
        management=api('organizerLogin',identifier=identifier,password='new-test-only-password')['managementToken']
        assert api('pairList',token=management)['devices']==[]
        reset_attempts()
        for i in range(8):api('pairRedeem',403,code='0'*16,label='Guess')
        api('pairRedeem',429,code='0'*16,label='Guess')
        print('Pairing: authenticated management, session expiry/logout, initial/password auth, replacement, expiry, replay, hashed tokens, room and schedule, management isolation, revocation, password change, rate limiting OK')
    finally:
        proc.terminate();proc.wait(timeout=5)
