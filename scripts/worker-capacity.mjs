// Exercise the real Workers runtime on loopback. Pass a local Wrangler CLI JS entrypoint.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, writeFile, mkdir, readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { randomBytes } from "node:crypto";
import WebSocket from "ws";
import { freePort, sleep } from "../tests/stand.mjs";

if (!process.argv[2]) throw Error("Pass the local Wrangler CLI JS entrypoint");
const local = "127.0.0.1", origin = "http://127.0.0.1";
await mkdir("test-results",{recursive:true});
const dir = await mkdtemp(resolve("test-results/worker-capacity-"));
const port = await freePort();
const room = "000000A1";
const db = createServer(async (req,res) => {
	let data="";
	for await (const chunk of req) data+=chunk;
	const ok = req.method==="POST" && req.url==="/rest/v1/rpc/sb_gateway_room" && JSON.parse(data).p_code===room;
	res.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify(ok));
});
db.listen(0,local); await once(db,"listening");
const config = join(dir,"wrangler.json");
const wrangler = JSON.parse(await readFile("deploy/cloudflare/wrangler.jsonc","utf8"));
await writeFile(config,JSON.stringify({...wrangler,name:"showbase-local-capacity",main:resolve("deploy/cloudflare/worker.mjs"),
	vars:{SITE_ORIGIN:origin,SUPABASE_URL:`http://127.0.0.1:${db.address().port}`}}));
const proc = spawn(process.execPath,[resolve(process.argv[2]),"dev","--local","--ip",local,"--port",String(port),"--config",config,"--persist-to",join(dir,"state")],{
	windowsHide:true, stdio:["ignore","pipe","pipe"],env:{...process.env,WRANGLER_SEND_METRICS:"false"}});
let logs="";
for(const stream of [proc.stdout,proc.stderr]) stream.on("data",b=>{logs=(logs+b).slice(-1500)});
const done=once(proc,"exit"), sockets=new Set();
async function connect(path) {
	const ws=new WebSocket(`ws://127.0.0.1:${port}/${path}?room=${room}`,path==="room"?{origin}:{});
	ws.on("error",()=>{});
	sockets.add(ws);
	ws.once("close",()=>sockets.delete(ws));
	await once(ws,"open",{signal:AbortSignal.timeout(4000)});
	return ws;
}
try {
	for(let i=0;i<120;i++) {
		if(proc.exitCode!==null) throw Error("Wrangler startup: "+logs);
		if(await fetch(`http://127.0.0.1:${port}/health`).then(r=>r.ok).catch(()=>false)) break;
		await sleep(250);
	}
	const host=await connect("host");
	const reg=once(host,"message",{signal:AbortSignal.timeout(4000)});
	host.send(JSON.stringify({v:1,type:"register",transport:"direct-only",room,device:randomBytes(32).toString("hex")}));
	assert.equal(JSON.parse((await reg)[0]).type,"registered");
	const peers=[];
	for(let i=0;i<45;i++){
		const ws=await connect("room");
		const grant=once(ws,"message",{signal:AbortSignal.timeout(4000)});
		ws.send(JSON.stringify({v:1,type:"join",room,role:"player",name:"Guest",resume:false,proof:randomBytes(32).toString("hex")}));
		const msg=JSON.parse((await grant)[0]);
		assert.equal(msg.type,"grant");
		const attach=once(host,"message",{signal:AbortSignal.timeout(4000)});
		ws.send(JSON.stringify(msg)); assert.equal(JSON.parse((await attach)[0]).type,"attach");
		peers.push(ws);
	}
	await assert.rejects(connect("room"),/429/);
	const closing=peers.pop(), detached=once(host,"message",{signal:AbortSignal.timeout(4000)});
	closing.close(1000);
	assert.equal(JSON.parse((await detached)[0]).type,"detach");
	await connect("room");
	console.log("PASS: 45 authenticated peer signaling sockets; 46th refused (429); graceful departure frees a slot; replacement admitted");
} finally {
	for(const ws of sockets) ws.terminate();
	proc.kill(); await done;
	db.closeAllConnections(); await new Promise(resolve=>db.close(resolve));
}
