import base64, hashlib, hmac, json, os, pathlib, socket, sqlite3, subprocess, tempfile, time, urllib.error, urllib.request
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
    cfg={'origin':origin,'password_hash':ph,'rate_secret':'test-only-secret','database':str(p/'test.sqlite'),'ice_servers':[]}
    def configure():
        (p/'config.php').write_text('<?php return '+subprocess.check_output(['php','-r','echo var_export(json_decode($argv[1],true),true);',json.dumps(cfg)],text=True)+';')
    configure()
    env=dict(os.environ,DENDRILA_VISIO_CONFIG=str(p/'config.php'))
    mailbox=p/'mailbox';mailbox.mkdir()
    sendmail=p/'sendmail';sendmail.write_text('#!/bin/sh\ncat > "$(mktemp '+str(mailbox)+'/message.XXXXXX)"\n');sendmail.chmod(0o700)
    server=subprocess.Popen(['php','-d','opcache.enable=0','-d','opcache.enable_cli=0','-d','sendmail_path='+str(sendmail),'-S',f'127.0.0.1:{port}','-t',str(ROOT/'public'),str(ROOT/'tests/router.php')],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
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
        assert h['iceServers']==[] and 'turnStatus' not in h and h['maxParticipants']==4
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
        initiator, responder=sorted([h,g],key=lambda peer:peer['peer'])
        call('signal',400,token=initiator['token'],to=responder['peer'],kind='restart',payload={})
        call('signal',token=responder['token'],to=initiator['peer'],kind='restart',payload={})
        restart=call('poll',token=initiator['token'])['signals'][-1]
        assert restart['kind']=='restart' and restart['payload']==[]
        call('poll',token=initiator['token'],ack=restart['id'])
        call('lock',403,token=g['token'],locked=True)
        call('lock',400,token=h['token'],locked=1)
        assert call('lock',token=h['token'],locked=True)['locked'] is True
        assert call('poll',token=g['token'])['locked'] is True
        assert call('poll',token=h2['token'])['locked'] is False
        call('join',409,name='Locked out',invite=h['invite'],previous=h2['token'])
        assert call('lock',token=h['token'],locked=False)['locked'] is False
        a=call('join',name='Third',invite=h['invite'])
        b=call('join',name='Fourth',invite=h['invite'])
        call('join',409,name='Fifth',invite=h['invite'])
        assert call('poll',token=a['token'])['hands']==[h['peer'],g['peer']]
        assert call('hand',token=a['token'],raised=True)['hands']==[h['peer'],g['peer'],a['peer']]
        call('lock',token=h['token'],locked=True)
        new=call('join',name='Guest reloaded',invite=h['invite'],previous=g['token'])
        call('poll',401,token=g['token'])
        assert len(call('poll',token=new['token'])['peers'])==4
        assert call('poll',token=new['token'])['hands']==[h['peer'],a['peer']]
        call('leave',token=a['token'])
        assert len(call('poll',token=new['token'])['peers'])==3
        assert call('poll',token=new['token'])['hands']==[h['peer']]
        call('close',token=h['token'])
        assert call('poll',401,token=new['token'])['error']=='L’organisateur a terminé la réunion.'
        call('join',404,name='Late',invite=h['invite'])
        # A reload within the grace period preserves organizer authority.
        visitor=call('join',name='Visitor',invite=h2['invite'])
        with sqlite3.connect(cfg['database']) as db:
            db.execute('UPDATE peers SET seen=? WHERE id=?',(int(time.time())-60,h2['peer']))
        call('lock',token=h2['token'],locked=True)
        resumed=call('join',name='Host reloaded',invite=h2['invite'],previous=h2['token'])
        assert resumed['host'] and resumed['room']==h2['room'] and resumed['locked']
        call('lock',token=resumed['token'],locked=False)
        call('poll',401,token=h2['token'])
        assert len(call('poll',token=visitor['token'])['peers'])==2
        # Guest inactivity must not close the room.
        with sqlite3.connect(cfg['database']) as db:
            db.execute('UPDATE peers SET seen=? WHERE id=?',(int(time.time())-121,visitor['peer']))
        call('poll',401,token=visitor['token'])
        assert len(call('poll',token=resumed['token'])['peers'])==1
        visitor=call('join',name='Visitor again',invite=h2['invite'])
        call('hand',token=visitor['token'],raised=True)
        call('signal',token=visitor['token'],to=resumed['peer'],kind='offer',payload={'type':'offer','sdp':'v=0'})
        call('leave',token=resumed['token'])
        assert call('poll',401,token=visitor['token'])['error']=='L’organisateur a terminé la réunion.'
        call('join',404,name='Late',invite=h2['invite'])
        with sqlite3.connect(cfg['database']) as db:
            assert db.execute('SELECT COUNT(*) FROM rooms WHERE id=?',(h2['room'],)).fetchone()[0]==0
            assert db.execute('SELECT COUNT(*) FROM peers WHERE room=?',(h2['room'],)).fetchone()[0]==0
            assert db.execute('SELECT COUNT(*) FROM hand_queue WHERE peer=?',(visitor['peer'],)).fetchone()[0]==0
            assert db.execute('SELECT COUNT(*) FROM signals WHERE src=?',(visitor['peer'],)).fetchone()[0]==0
        # Simulate closing the organizer's tab / losing the network without waiting.
        abandoned=call('create',name='Absent host',password=pwd)
        waiting=call('join',name='Waiting guest',invite=abandoned['invite'])
        with sqlite3.connect(cfg['database']) as db:
            db.execute('UPDATE peers SET seen=? WHERE id=?',(int(time.time())-121,abandoned['peer']))
        call('poll',401,token=waiting['token'])
        with sqlite3.connect(cfg['database']) as db:
            assert db.execute('SELECT COUNT(*) FROM rooms WHERE id=?',(abandoned['room'],)).fetchone()[0]==0
        call('join',404,name='Late',invite=abandoned['invite'],previous=abandoned['token'])
        # Legacy orphan rooms must be removed, even on a rejected join.
        orphan=call('create',name='Legacy host',password=pwd)
        orphan_guest=call('join',name='Legacy guest',invite=orphan['invite'])
        with sqlite3.connect(cfg['database']) as db:
            db.execute('PRAGMA foreign_keys=ON')
            db.execute('DELETE FROM peers WHERE id=?',(orphan['peer'],))
        call('join',404,name='Late',invite=orphan['invite'])
        with sqlite3.connect(cfg['database']) as db:
            assert db.execute('SELECT COUNT(*) FROM rooms WHERE id=?',(orphan['room'],)).fetchone()[0]==0
        call('poll',401,token=orphan_guest['token'])
        # Explicit capacity and Coturn credentials; the shared secret stays private.
        shared='test-coturn-shared-secret-not-for-production'
        cfg.update(max_participants=8,turn_provider='coturn',coturn={'urls':['turn:turn.example.invalid:3478?transport=udp'],'shared_secret':shared})
        configure()
        group=call('create',name='Group',password=pwd)
        assert group['maxParticipants']==8 and group['turnStatus']=='ready', (group.get('maxParticipants'),group.get('turnStatus'))
        guests=[call('join',name='Guest '+str(i),invite=group['invite']) for i in range(7)]
        assert call('poll',token=group['token'])['maxParticipants']==8
        assert len(call('poll',token=group['token'])['peers'])==8
        call('join',409,name='Ninth',invite=group['invite'])
        users=set()
        for member in [group,*guests]:
            assert shared not in json.dumps(member)
            relay=member['iceServers'][0]
            username=relay['username']
            assert int(username.split(':')[0])>time.time()+14400
            assert relay['credential']==base64.b64encode(hmac.new(shared.encode(),username.encode(),hashlib.sha1).digest()).decode()
            users.add(username)
        assert len(users)==8
        call('close',token=group['token'])
        cfg['max_participants']=9;configure()
        call('poll',503)
        cfg['max_participants']=4;configure()
        for target in ['/private/config.php','/.git/config','/test.sqlite']:
            try:
                urllib.request.urlopen(origin+target,timeout=3)
                raise AssertionError('Private file accessible: '+target)
            except urllib.error.HTTPError as e:
                assert e.code==404
        # Scheduled links must survive until the organizer opens the room.
        with sqlite3.connect(cfg['database']) as db:
            db.execute('DELETE FROM attempts')
        cfg['organizer_identifier']='host@example.invalid';configure()
        call('create',403,name='Host',password=pwd,identifier='wrong@example.invalid')
        plain=call('create',name='No recording',password=pwd,identifier='host@example.invalid')
        assert not plain['recording']
        call('record',403,token=plain['token'],active=True)
        call('close',token=plain['token'])
        future=call('schedule',name='Host',password=pwd,identifier='HOST@example.invalid',title='Future',starts=int(time.time())+3600,recording=True)
        call('join',409,name='Guest',invite=future['invite'])
        call('start',409,name='Host',invite=future['invite'],hostKey=future['hostKey'])
        call('start',404,name='Host',invite=future['invite'],hostKey='f'*64)
        with sqlite3.connect(cfg['database']) as db:
            db.execute('UPDATE scheduled_rooms SET starts=? WHERE invite=?',(int(time.time())+60,hashlib.sha256(future['invite'].encode()).hexdigest()))
        host=call('start',name='Host',invite=future['invite'],hostKey=future['hostKey'])
        assert host['host'] and host['recording'] and host['invite']==future['invite']
        guest=call('join',name='Guest',invite=future['invite'])
        assert not guest['host'] and guest['recording']
        call('record',token=guest['token'],active=True)
        assert call('poll',token=host['token'])['recorders']==['Guest']
        call('record',token=host['token'],active=True)
        assert set(call('poll',token=guest['token'])['recorders'])=={'Host','Guest'}
        call('record',token=guest['token'],active=False)
        assert call('poll',token=host['token'])['recorders']==['Host']
        call('start',404,name='Host',invite=future['invite'],hostKey=future['hostKey'])
        call('close',token=host['token'])
        call('join',404,name='Guest',invite=future['invite'])
        # Notifications are explicit, selectable, personalized and never expose codes.
        cfg['invitation_from']='visio@example.invalid';configure()
        with sqlite3.connect(cfg['database']) as db:
            db.execute('DELETE FROM attempts')
        private=call('schedule',name='Host',password=pwd,identifier='host@example.invalid',title='Private',starts=int(time.time())+600,participants=['one@example.invalid','two@example.invalid'])
        first,second=private['invitations']
        assert first=={'email':'one@example.invalid','sent':False} and second=={'email':'two@example.invalid','sent':False}
        assert not list(mailbox.iterdir())
        assert call('lobby',invite=private['invite'])['requiresCode']
        assert call('lobby',invite=private['invite'])['state']=='waiting'
        call('inviteList',404,invite=private['invite'],hostKey='f'*64)
        assert call('inviteList',invite=private['invite'],hostKey=private['hostKey'])['invitations']==[first,second]
        call('manualLink',404,invite=private['invite'],hostKey='f'*64,email=first['email'])
        manual=call('manualLink',invite=private['invite'],hostKey=private['hostKey'],email=first['email'])['access']
        assert len(manual)==64 and not list(mailbox.iterdir())
        assert call('manualLink',invite=private['invite'],hostKey=private['hostKey'],email=first['email'])['access']==manual
        fields=dict(invite=private['invite'],hostKey=private['hostKey'],subject='Invitation privée',message='Texte personnalisé')
        call('notify',400,**fields,recipients=[])
        call('notify',409,**fields,recipients=['other@example.invalid'])
        result=call('notify',**fields,recipients=[first['email']])
        assert result['invitations']==[dict(first,sent=True),second]
        files=list(mailbox.iterdir());assert len(files)==1
        mail=files[0].read_text();assert 'one@example.invalid' in mail and 'two@example.invalid' not in mail and 'Texte personnalisé' in mail
        code1=mail.split('Votre code individuel : ')[1].splitlines()[0].strip()
        assert len(code1)==32 and code1 not in json.dumps(result)
        call('notify',409,**fields,recipients=[first['email']])
        result=call('notify',**fields,recipients=[second['email']])
        secondMail=next(x for x in mailbox.iterdir() if x not in files).read_text()
        code2=secondMail.split('Votre code individuel : ')[1].splitlines()[0].strip()
        assert len(code2)==32 and code2!=code1 and code2 not in json.dumps(result)
        call('join',409,name='Guest',invite=private['invite'],code=code1)
        organizer=call('start',name='Host',invite=private['invite'],hostKey=private['hostKey'])
        assert call('lobby',invite=private['invite'])['state']=='open'
        call('join',403,name='Guest',invite=private['invite'])
        call('join',403,name='Guest',invite=private['invite'],code='0'*32)
        call('join',403,name='Guest',invite=private['invite'],access='b'*64)
        invited=call('join',name='One',invite=private['invite'],access=manual)
        call('join',409,name='Other',invite=private['invite'],code=code1)
        resumed=call('join',name='One',invite=private['invite'],previous=invited['token'])
        call('join',409,name='Other',invite=private['invite'],code=code1)
        call('leave',token=resumed['token'])
        call('join',name='One',invite=private['invite'],code=code1)
        call('join',name='Two',invite=private['invite'],code=code2)
        call('close',token=organizer['token'])
        call('lobby',404,invite=private['invite'])
        # Recovery is generic, private, time-limited, and one-time.
        before=set(mailbox.iterdir())
        assert call('requestRecovery',email='wrong@example.invalid')=={'ok':True}
        assert set(mailbox.iterdir())==before
        assert call('requestRecovery',email='HOST@example.invalid')=={'ok':True}
        recovery_mail=next(x for x in mailbox.iterdir() if x not in before).read_text()
        assert 'host@example.invalid' in recovery_mail
        recovery=recovery_mail.split('/#reset=')[1].splitlines()[0].strip()
        assert len(recovery)==64
        call('resetPassword',400,resetToken='a'*64,password='new-secure-password')
        call('resetPassword',400,resetToken=recovery,password='short')
        assert call('resetPassword',resetToken=recovery,password='new-secure-password')=={'ok':True}
        call('resetPassword',400,resetToken=recovery,password='other-secure-password')
        call('create',403,name='Host',password=pwd,identifier='host@example.invalid')
        recovered=call('create',name='Host',password='new-secure-password',identifier='host@example.invalid')
        call('close',token=recovered['token'])
        print('HTTP smoke: access, invitations, isolation, signal ACK and restart, room lock, authenticated hand queue ordering/isolation/rejoin/leave, capacity, organizer reload and leave, guest inactivity, host timeout, orphan purge, cascade, close, private files OK')
    finally:
        server.terminate()
        server.wait(timeout=5)
