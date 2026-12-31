import asyncio,json,os,subprocess,threading,time,sys,shutil,base64,secrets,urllib.request,urllib.error,re
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
import websockets,webauthn
from webauthn.helpers import base64url_to_bytes as b64d
S=os.environ['S'];P=os.environ['MUSIKEY']  # scratch folder and project folder;PASS=[]
fails=0
def ok(c,m,x=''):
    global fails; fails+=not c; print(f"[web] {'PASS' if c else 'FAIL'} {m} {'' if c else x}",flush=True)
class H(BaseHTTPRequestHandler):
    def do_GET(s): s.send_response(200);s.send_header('Content-Type','text/html');s.end_headers();s.wfile.write(b'<!doctype html><title>t</title>test site')
    def log_message(*a):0
threading.Thread(target=ThreadingHTTPServer(('127.0.0.1',8765),H).serve_forever,daemon=True).start()
def appjs(c,path='/'):
    return json.loads(urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:9899'+path,c.encode()),timeout=20).read() or 'null')
async def app(c,path='/'): return await asyncio.to_thread(appjs,c,path)
async def until(c,m,t=15):
    e=time.time()+t
    while time.time()<e:
        try:
            if await app(f'!!({c})'): return True
        except Exception: pass
        await asyncio.sleep(.1)
    ok(False,'timeout '+m,await app("document.getElementById('status').textContent")); return False
opened=lambda i:f"!document.getElementById('{i}').hidden"
status=lambda:app("document.getElementById('status').textContent")
play=lambda pad,t:f"for(const n of {json.dumps(t)})document.querySelector('#{pad} .pad-key[data-note=\"'+n+'\"]').click();"
N=['C','C♯','D','D♯','E','F','F♯','G','G♯','A','A♯','B']
async def answer(pw=None):
    if await until(opened('passkeyDialog'),'passkey prompt'):
        await app(play('passkeyPad',PASS if pw is None else pw)+"document.getElementById('passkeyOk').click()")
class Bidi:
    def __init__(s,ws): s.ws=ws;s.n=0;s.w={};asyncio.create_task(s.rd())
    async def rd(s):
        async for m in s.ws:
            d=json.loads(m); f=s.w.pop(d.get('id'),None)
            if f and not f.done(): f.set_result(d)
    async def __call__(s,method,**p):
        s.n+=1;f=s.w[s.n]=asyncio.get_running_loop().create_future();await s.ws.send(json.dumps(dict(id=s.n,method=method,params=p)));d=await f
        if d['type']=='error': raise Exception(method+' '+d['message'])
        return d['result']
    async def js(s,ctx,expr):
        r=await s('script.evaluate',expression=f"(async()=>JSON.stringify(await ({expr})))()",target={'context':ctx},awaitPromise=True,userActivation=True)
        if r['type']!='success': raise Exception(r['exceptionDetails']['text'])
        return json.loads(r['result'].get('value','null'))
B="const d=t=>Uint8Array.from(atob(t.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));"
def cr(ch,rp='localhost',ex=(),uid='dXNlcjE',extra=''): return f"(async()=>{{{B}try{{const c=await navigator.credentials.create({{publicKey:{{rp:{{id:{json.dumps(rp)},name:'T'}},user:{{id:d('{uid}'),name:'zed',displayName:'Z'}},challenge:d('{ch}'),pubKeyCredParams:[{{type:'public-key',alg:-7}}],excludeCredentials:{json.dumps(list(ex))}.map(i=>({{type:'public-key',id:d(i)}}))}}{extra}}});return {{...c.toJSON(),inst:c instanceof PublicKeyCredential&&c.response instanceof AuthenticatorAttestationResponse&&c.rawId.byteLength===32&&c.response.getPublicKey().byteLength>80}}}}catch(e){{return {{error:e.name}}}}}})()"
def gt(ch,rp='localhost',al=(),extra=''): return f"(async()=>{{{B}try{{const c=await navigator.credentials.get({{publicKey:{{rpId:{json.dumps(rp)},challenge:d('{ch}'),allowCredentials:{json.dumps(list(al))}.map(i=>({{type:'public-key',id:d(i)}}))}}{extra}}});return c.toJSON()}}catch(e){{return {{error:e.name}}}}}})()"
ch=lambda:base64.urlsafe_b64encode(secrets.token_bytes(32)).rstrip(b'=').decode()
def post(path,body,**h):
    try: return urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:9817'+path,json.dumps(body).encode(),{'Content-Type':'application/json',**h}),timeout=5).status
    except urllib.error.HTTPError as e: return e.code
async def main(mode):
    for d in ('ud-web','ffp'): shutil.rmtree(f'{S}/{d}',ignore_errors=True); os.makedirs(f'{S}/{d}')
    env={k:v for k,v in os.environ.items() if k!='ELECTRON_RUN_AS_NODE'}
    a=subprocess.Popen([P+'/node_modules/electron/dist/electron',S+'/t/web.js','--mute-audio'],env={**env,'APPDIR':P,'UD':S+'/ud-web'},stdout=open(S+'/t/webapp.log','w'),stderr=subprocess.STDOUT)
    f=subprocess.Popen(['firefox','--headless','--no-remote','--remote-allow-system-access','-profile',S+'/ffp','--remote-debugging-port','9333'],env={**env,'MOZ_REMOTE_ALLOW_SYSTEM_ACCESS':'1'},stdout=open(S+'/t/ff.log','w'),stderr=subprocess.STDOUT)
    try:
        await until(opened('helpDialog'),'app',25)
        await app(f"document.getElementById('helpClose').click();document.getElementById('username').value='Zed';document.getElementById('enrollBtn').click()")
        await until(opened('learnDialog'),'learn')
        PASS[:]=[N.index(x) for x in await app("[...document.querySelectorAll('#learnNotes .chip')].map(c=>c.textContent)")]
        await app("document.getElementById('learnNext').click();document.getElementById('learnSkip').click();"+play('learnPad',PASS)+'1')
        await until("/is ready/.test(document.getElementById('status').textContent)",'key')
        for _ in range(60):
            try: ws=await websockets.connect('ws://127.0.0.1:9333/session',max_size=None);break
            except Exception: await asyncio.sleep(.3)
        b=Bidi(ws);await b('session.new',capabilities={})
        await b('webExtension.install',extensionData={'type':'path','path':P+'/browser-extension'})
        ok(True,'extension installs in Firefox')
        prefs=open(S+'/ffp/prefs.js').read() if os.path.exists(S+'/ffp/prefs.js') else ''
        for _ in range(30):
            m=re.search(r'passkeys@musikey\.local\\+":\\+"([0-9a-f-]{36})',prefs)
            if m: break
            await asyncio.sleep(.3);prefs=open(S+'/ffp/prefs.js').read() if os.path.exists(S+'/ffp/prefs.js') else ''
        ctx=(await b('browsingContext.create',type='tab'))['context']
        go=lambda u:b('browsingContext.navigate',context=ctx,url=u,wait='complete')
        await go('http://localhost:8765/')
        await mode(b,ctx,go,m.group(1) if m else None)
    finally:
        f.terminate();a.terminate()
        for p in (f,a):
            try:p.wait(5)
            except Exception:p.kill()
    print('[web] done, failures:',fails);sys.exit(fails>0)
async def connect(b,uuid):
    u=f'moz-extension://{uuid}/popup.html'
    cc=(await b('browsingContext.getTree',**{'moz:scope':'chrome','maxDepth':0}))['contexts'][0]['context']
    r=await b('script.evaluate',expression=f"gBrowser.addTab('{u}',{{triggeringPrincipal:Services.scriptSecurityManager.getSystemPrincipal()}});1",target={'context':cc},awaitPromise=False)
    if r['type']!='success': print(r)
    for _ in range(40):
        pc=next((c['context'] for c in (await b('browsingContext.getTree'))['contexts'] if c['url']==u),None)
        if pc: break
        await asyncio.sleep(.1)
    await asyncio.sleep(.7)
    st=await b.js(pc,"document.getElementById('message').textContent");ok('Connect this browser' in st,'popup asks to connect',st)
    await b.js(pc,"(document.getElementById('connect').click(),1)");await until(opened('confirmDialog'),'connect prompt');await app(S+'/t/w-connect.png','/shot');await app("document.getElementById('confirmOk').click()");await asyncio.sleep(1)
    st=await b.js(pc,"document.getElementById('message').textContent");ok(st.startswith('Connected'),'connected after approval in the app',st)
    if fails: raise SystemExit('setup failed')
async def local(b,ctx,go,uuid):
    O='http://localhost:8765'
    prompts=lambda:app(f"{opened('passkeyDialog')}||{opened('confirmDialog')}")
    avail=await b.js(ctx,"PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()");ok(avail is False,'not offered before connecting',avail)
    await connect(b,uuid)
    ok(await b.js(ctx,"PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()"),'offered once connected')
    async def run(e,pw=None):
        t=asyncio.create_task(b.js(ctx,e));await answer(pw);return await t
    c=ch();t=asyncio.create_task(b.js(ctx,cr(c)));await until(opened('passkeyDialog'),'p');await asyncio.sleep(.3);await app(S+'/t/w-create.png','/shot');await answer();r=await t
    v=None
    try: v=webauthn.verify_registration_response(credential=r,expected_challenge=b64d(c),expected_rp_id='localhost',expected_origin=O,require_user_verification=True)
    except Exception as e: ok(False,'registration',repr(e)+str(r))
    ok(bool(v),'site accepts new passkey (independent library)');ok(r.get('inst'),'looks like a normal browser result')
    async def signin(al):
        c=ch();r=await run(gt(c,al=al))
        try: return webauthn.verify_authentication_response(credential=r,expected_challenge=b64d(c),expected_rp_id='localhost',expected_origin=O,credential_public_key=v.credential_public_key,credential_current_sign_count=0,require_user_verification=True) and r['response']['userHandle']=='dXNlcjE'
        except Exception as e: return print(e,r)
    ok(await signin([r['id']]),'sign-in verified');ok(await signin([]),'sign-in without a username verified');ok('signing you in as "zed"' in await status(),'app says what happened',await status())
    ok((await run(cr(ch(),ex=[r['id']])))=={'error':'InvalidStateError'},'duplicate passkey refused')
    ok(await b.js(ctx,cr(ch(),rp='example.com'))=={'error':'SecurityError'} and not await prompts(),'page cannot claim to be example.com')
    ok(await b.js(ctx,gt(ch(),rp='example.com'))=={'error':'SecurityError'} and not await prompts(),'...or use its passkeys')
    await b.js(ctx,"fetch('http://127.0.0.1:9817/passkey/request',{method:'POST',mode:'no-cors',body:JSON.stringify({type:'get',origin:'https://example.com',challenge:'YWJj',allow:[]})}).then(()=>1,()=>0)");await b.js(ctx,"fetch('http://127.0.0.1:9817/passkey/connect',{method:'POST',mode:'no-cors'}).then(()=>1,()=>0)");await asyncio.sleep(.4)
    ok(not await prompts(),'page talking to the app directly gets no prompt')
    X={'Origin':f'moz-extension://{uuid}'};q={'type':'get','origin':O,'challenge':'YWJj','allow':[]}
    ok(post('/passkey/request',q)==403 and post('/passkey/request',q,Origin='https://evil.com')==403,'no or web origin: 403');ok(post('/passkey/request',q,**X)==401 and post('/passkey/request',q,**X,Authorization='Bearer '+'a'*43)==401,'missing or wrong token: 401');ok(post('/passkey/status',{},**X,Host='evil.com:9817')==403,'rebound host name: 403')
    t=asyncio.create_task(b.js(ctx,gt(ch())));await until(opened('passkeyDialog'),'p');await app("document.getElementById('passkeyCancel').click()");ok((await t)=={'error':'NotAllowedError'},'Cancel tells the site no')
    t=asyncio.create_task(b.js(ctx,gt(ch(),extra=',signal:AbortSignal.timeout(1500)')));await until(opened('passkeyDialog'),'p');r2=await t;await asyncio.sleep(.5);ok(r2=={'error':'TimeoutError'} and not await prompts(),'site gives up: prompt closes',r2)
    r3=await run(gt(ch()),PASS[:15]+[(PASS[15]+1)%12]);ok(r3=={'error':'NotAllowedError'} and '4 tries left' in await status(),'wrong tune refused and counted',str(r3)+await status());await asyncio.sleep(2.5)
async def pause(b,ctx,go,uuid):
    await connect(b,uuid);t=asyncio.create_task(b.js(ctx,cr(ch())));await until(opened('passkeyDialog'),'p');await asyncio.sleep(38);await answer();x=await t;ok('response' in x,'still works after a 38s pause at the prompt',x)
async def io(b,ctx,go,uuid):
    await connect(b,uuid);await go('https://webauthn.io/');u='mk'+secrets.token_hex(6)
    await b.js(ctx,f"(()=>{{const i=document.querySelector('#input-email');i.value='{u}';i.dispatchEvent(new Event('input',{{bubbles:true}}));return 1}})()")
    await b.js(ctx,"(document.querySelector('#register-button').click(),1)");await until(opened('passkeyDialog'),'io register');await asyncio.sleep(.3);await app(S+'/t/w-io.png','/shot');await answer();await until("/is saved in/.test(document.getElementById('status').textContent)",'saved');await asyncio.sleep(2)
    t=await b.js(ctx,"document.body.innerText");ok(bool(re.search('Success',t)),'webauthn.io accepts the new passkey',t[:900])
    await b.js(ctx,"(document.querySelector('#login-button').click(),1)");await answer();await until("/is signing you in/.test(document.getElementById('status').textContent)",'signed');await asyncio.sleep(3)
    t=await b.js(ctx,"location.href+' '+document.body.innerText");ok("logged in" in t.lower(),'webauthn.io signs in with MusiKey',t[:900])
    open(S+'/t/w-site.png','wb').write(base64.b64decode((await b('browsingContext.captureScreenshot',context=ctx))['data']))
asyncio.run(main({'local':local,'pause':pause,'io':io}[sys.argv[1]]))
