import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir } from "node:fs/promises";
import { resolve, join } from "node:path";
import { createInterface } from "node:readline";
import { freePort } from "../tests/stand.mjs";

const root=await mkdtemp(resolve("dist/lotomal-install-"));
execFileSync(resolve("artifacts/Showbase-lotomal-lab-Setup.exe"),["--verify-install"],{env:{...process.env,SHOWBASE_INSTALL_TEST_ROOT:root},timeout:60000,windowsHide:true});
const scope=join(root,"lotomal-lab");
const dirs=await readdir(scope,{withFileTypes:true});
const build=dirs.find(d=>d.isDirectory() && /^\d+\.\d+\.\d+-/.test(d.name));
assert.ok(build);
const runtime=join(scope,build.name,"runtime");
const child=spawn(join(runtime,"node.exe"),["supervisor.mjs"],{cwd:runtime,windowsHide:true,
	env:{...process.env,SHOWBASE_PROFILE:join(root,"profile"),SHOWBASE_PLATFORM_PORT:String(await freePort())},
	stdio:["pipe","pipe","ignore"]});
const done=once(child,"exit"), lines=createInterface({input:child.stdout});
let next, state, error;
lines.on("line",line=>{
	const msg=JSON.parse(line);
	if(msg.type==="state") state=msg;
	if(msg.type==="error") error=msg.message;
	if(msg.type==="done") next?.();
});
async function command(cmd,value) {
	error=undefined;
	await new Promise((ok,fail)=>{
		const timer=setTimeout(()=>fail(Error("Timed out: "+cmd)),20000);
		next=()=>{clearTimeout(timer);ok();};
		child.stdin.write(JSON.stringify({cmd,value})+"\n");
	});
	if(error) throw Error(error);
}
try {
	await command("select","lotomal");
	assert.equal(state.gameId,"lotomal");
	await command("install");
	assert.equal(state.installed,true);
	await command("guests",false);
	await command("start");
	assert.ok(state.online && state.running && state.localReady && !state.publicPilot && !state.guestOpen);
	const code=state.code;
	await command("stop"); await command("recover"); assert.equal(state.code,code);
	await command("stop"); await command("remove"); assert.equal(state.installed,false);
	await command("install"); await command("recover"); assert.equal(state.code,code);
	await command("stop");
	await command("remove");
	await assert.rejects(command("public-pilot",true),/локальн/);
	console.log("PASS installed package: select, verified install, private room, stop, recover, uninstall, reinstall, same room, public mode disabled");
	console.log(join(scope,build.name,"ShowbaseHost.exe"));
} finally {
	child.stdin.end();
	const timer=setTimeout(()=>child.kill(),12000);
	try {assert.equal((await done)[0],0);} finally {clearTimeout(timer);lines.close();}
}
