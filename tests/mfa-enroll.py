"""Exercise the actual CLI with a pseudo-terminal. Never print its secrets."""
import base64, hashlib, hmac, json, os, pathlib, pty, re, select, sqlite3, stat, subprocess, tempfile, time
root=pathlib.Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory() as temp:
    folder=pathlib.Path(temp)
    config=folder/'config.php'
    config.write_text("""<?php return ['origin'=>'https://visio.example.invalid','database'=>__DIR__.'/check.sqlite',
    'password_hash'=>'not-a-real-password','rate_secret'=>'test-only'];""")
    target=folder/'organizer-mfa.json'
    def exercise(rotate=False,confirm=True):
        master,slave=pty.openpty()
        args=['php',str(root/'tools/organizer-mfa.php'),str(config)]
        if rotate:args+=['--rotate']
        process=subprocess.Popen(args,stdin=slave,stdout=slave,stderr=slave)
        os.close(slave)
        def until(prompt):
            data=b''
            while prompt.encode() not in data:
                if not select.select([master],[],[],8)[0]:raise AssertionError('CLI prompt did not arrive')
                block=os.read(master,4096)
                if not block:raise AssertionError('Unexpected CLI exit')
                data+=block
            return data.decode()
        try:
            label=until('Code à six chiffres')
            seed=re.search(r'Clé : ([A-Z2-7]{32})',label).group(1)
            key=base64.b32decode(seed)
            if time.time()%30>28:time.sleep(2)
            counter=int(time.time())//30
            digest=hmac.new(key,counter.to_bytes(8,'big'),'sha1').digest()
            at=digest[-1]&15
            code=(int.from_bytes(digest[at:at+4],'big')&0x7fffffff)%1000000
            os.write(master,('%06d\n'%code).encode())
            reply=until('Saisissez ACTIVER')
            recovery=re.findall(r'(?:[0-9a-f]{6}-){3}[0-9a-f]{6}',reply)
            assert len(set(recovery))==10
            os.write(master,b'ACTIVER\n' if confirm else b'NON\n')
            assert process.wait(timeout=10)==(0 if confirm else 1)
            if confirm:
                assert stat.S_IMODE(target.stat().st_mode)==0o600
                record=json.loads(target.read_text())
                assert base64.b64decode(record['key'])==key
                assert len(record['recovery'])==10
                for item in recovery:
                    raw=item.replace('-','')
                    assert raw not in target.read_text()
                    assert hmac.new(key,('backup:'+raw).encode(),'sha256').hexdigest() in record['recovery']
                with sqlite3.connect(folder/'check.sqlite') as db:
                    assert db.execute('SELECT step FROM mfa_used WHERE id=?',(hmac.new(key,b'otp-counter','sha256').hexdigest(),)).fetchone()==(counter,)
        finally:
            os.close(master)
            if process.poll() is None:process.kill();process.wait()
    exercise(confirm=False)
    assert not target.exists()
    exercise()
    old=target.read_bytes()
    with sqlite3.connect(folder/'check.sqlite') as db:
        db.execute("INSERT INTO scheduled_rooms VALUES('a','b',?,?,0,'Meeting')",(int(time.time())+600,int(time.time())+1200))
    exercise(rotate=True)
    assert target.read_bytes()!=old
    with sqlite3.connect(folder/'check.sqlite') as db:
        assert db.execute('SELECT count(*) FROM scheduled_rooms').fetchone()[0]==1
    print('MFA terminal: enrollment, cancellation, key rotation, code hashing, plan preservation and permissions OK')
