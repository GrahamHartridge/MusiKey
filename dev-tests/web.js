// the real app plus a test-only remote control on 9899
const {app,BrowserWindow}=require('electron');const http=require('http');const P=process.env.APPDIR;
app.setPath('userData',process.env.UD);app.setAppPath(P);require(P+'/dist/main/main.js');
app.whenReady().then(()=>http.createServer((q,r)=>{let b='';q.on('data',c=>b+=c);q.on('end',async()=>{const w=BrowserWindow.getAllWindows()[0];w.webContents.setBackgroundThrottling(false);try{if(q.url==='/shot'){require('fs').writeFileSync(b,(await w.webContents.capturePage()).toPNG());r.end('1')}else r.end(JSON.stringify(await w.webContents.executeJavaScript(b,true))??'null')}catch(e){r.statusCode=500;r.end(String(e))}})}).listen(9899,'127.0.0.1'));
