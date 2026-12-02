import { hello, join, grant, browserAction, signal, visibility, delivery, parse, reject, errorCode } from "../../packages/protocol/index.ts";

const send = (socket, value) => socket.send(JSON.stringify(value));
const textSize = new TextEncoder();
const digest = async key => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",textSize.encode(key))), b => b.toString(16).padStart(2,"0")).join("");
const roomPattern = /^[A-F0-9]{8}$/;
function bindings(env) {
  return JSON.parse(env.PILOT_DEVICES || "{}");
}
const reply = (data, status=200) => Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
export default {
  async fetch(request,env) {
    const url = new URL(request.url);
    if(request.method !== "GET") return new Response(null,{status:405});
    if(url.pathname === "/health") return reply({service:"showbase-relay",protocol:1});
    const devices=bindings(env);
    if(url.pathname === "/directory"){
      const entries = await Promise.all(Object.keys(devices).filter(k=>roomPattern.test(k)).slice(0,8).map(async code=>{
        const stub=env.ROOMS.get(env.ROOMS.idFromName(code));
        return (await stub.fetch("https://internal/listing")).json();
      }));
      return reply({lobbies:entries.filter(Boolean)});
    }
    const code=url.searchParams.get("room");
    if (!["/host","/room"].includes(url.pathname) || !roomPattern.test(code||"") || !Object.hasOwn(devices,code)) return new Response(null,{status:404});
    if(request.headers.get("Upgrade")?.toLowerCase()!=="websocket") return new Response(null,{status:426});
    const origin=request.headers.get("Origin");
    if(url.pathname==="/room" ? origin!==env.SITE_ORIGIN : origin!==null) return new Response(null,{status:403});
    const allowed=await env.UPGRADES.limit({key:request.headers.get("CF-Connecting-IP")||"unknown"});
    if(!allowed.success) return new Response(null,{status:429});
    return env.ROOMS.get(env.ROOMS.idFromName(code)).fetch(request);
  }
};
export class PilotRoom {
  constructor(ctx,env){this.ctx=ctx; this.env=env; this.pending=new Map();}
  currentHost(){return this.ctx.getWebSockets("host").find(s=>s.readyState===1 && s.deserializeAttachment()?.ready && s.deserializeAttachment().fingerprint===bindings(this.env)[s.deserializeAttachment().room]);}
  async fetch(request){
    const url=new URL(request.url);
    if(url.pathname==="/listing"){
      const state=this.currentHost()?.deserializeAttachment();
      return reply(state?.game==="showbase.test-game" ? {code:state.room,title:"Счётчик",gameId:state.game} : null);
    }
    const isHost=url.pathname==="/host";
    if(this.ctx.getWebSockets().length>=48 || (isHost && this.ctx.getWebSockets("host").length>=3)) return new Response(null,{status:429});
    const pair=new WebSocketPair(), socket=pair[1], peer=crypto.randomUUID();
    this.ctx.acceptWebSocket(socket,[isHost?"host":"peer",peer]);
    socket.serializeAttachment({isHost,peer,room:url.searchParams.get("room"),ready:false,count:0,since:Date.now()});
    const timer=setTimeout(()=>{if(!socket.deserializeAttachment()?.ready) socket.close(1008,"AUTH_TIMEOUT");this.pending.delete(peer);},5000);
    this.pending.set(peer,{timer});
    return new Response(null,{status:101,webSocket:pair[0]});
  }
  authenticated(socket,s){
    const p=this.pending.get(s.peer);
    if(p) clearTimeout(p.timer);
    this.pending.delete(s.peer);
    s.ready=true;
    socket.serializeAttachment(s);
  }
  async webSocketMessage(socket,raw){
    const s=socket.deserializeAttachment();
    try {
      if(typeof raw!=="string" || raw.length>16384 || textSize.encode(raw).length>16384) reject("INVALID_PAYLOAD");
      if(Date.now()-s.since>=1000){s.since=Date.now();s.count=0;}
      if(++s.count>(s.isHost?512:20)) reject("RATE_LIMITED");
      socket.serializeAttachment(s);
      const value=JSON.parse(raw);
      if(s.isHost){
        if(!s.ready){
          const reg=parse(hello,value);
          s.fingerprint=await digest(reg.device);
          if(reg.room!==s.room || s.fingerprint!==bindings(this.env)[s.room]) reject("UNAUTHENTICATED");
          if(this.currentHost()) reject("HOST_BUSY");
          s.mode=reg.transport || "protected";s.game=reg.listing?.gameId;
          this.authenticated(socket,s);
          send(socket,{v:1,type:"registered",room:s.room});
          return;
        }
        if(s.fingerprint!==bindings(this.env)[s.room]) reject("UNAUTHENTICATED");
        if(value.type==="visibility"){s.game=parse(visibility,value).listing?.gameId;socket.serializeAttachment(s);return;}
        const msg=parse(delivery,value);
        const peer=this.ctx.getWebSockets(msg.peer).find(p=>p.deserializeAttachment()?.generation===s.peer);
        if(peer?.readyState!==1) return;
        if(msg.type==="deliver") send(peer,msg.body);
        else {send(peer,{v:1,type:"reject",code:msg.code});peer.close(4003,msg.code);}
        return;
      }
      const host=this.currentHost(),hs=host?.deserializeAttachment();
      if(!host) reject("HOST_OFFLINE");
      if(!s.ready){
        const p=this.pending.get(s.peer);
        if(!p) reject("UNAUTHENTICATED");
        if(!p.request){
          p.request=parse(join,value);
          if(p.request.room!==s.room) reject("ROOM_NOT_FOUND");
          s.generation=hs.peer;socket.serializeAttachment(s);
          p.token=Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,"0")).join("");
          p.until=Date.now()+3000;send(socket,{v:1,type:"grant",token:p.token});return;
        }
        if(parse(grant,value).token!==p.token || Date.now()>=p.until || s.generation!==hs.peer) reject("UNAUTHENTICATED");
        this.authenticated(socket,s);send(host,{v:1,type:"attach",peer:s.peer,join:p.request});return;
      }
      if(s.generation!==hs.peer) reject("HOST_OFFLINE");
      if(value.type==="signal"){
        if(hs.mode==="protected") reject("FORBIDDEN");
        send(host,{v:1,type:"signal",peer:s.peer,signal:parse(signal,value)});return;
      }
      if(hs.mode==="direct-only") reject("FORBIDDEN");
      const msg=parse(browserAction,value);
      if(msg.type==="ping"){send(host,{v:1,type:"ping",peer:s.peer,id:msg.id});return;}
      if(msg.room!==s.room) reject("ROOM_NOT_FOUND");
      send(host,{v:1,type:"dispatch",peer:s.peer,command:msg});
    } catch(err){
      const code=errorCode(err);
      try{send(socket,{v:1,type:"reject",code});}finally{socket.close(1008,code);}
    }
  }
  webSocketClose(socket){
    const s=socket.deserializeAttachment(),p=this.pending.get(s.peer);
    if(p){clearTimeout(p.timer);this.pending.delete(s.peer);}
    if(s.ready && s.isHost) {
      for(const other of this.ctx.getWebSockets("peer")) if(other.deserializeAttachment()?.generation===s.peer) other.close(4010,"HOST_OFFLINE");
    } else if(s.ready){
      const host=this.currentHost();
      if(host?.deserializeAttachment().peer===s.generation) send(host,{v:1,type:"detach",peer:s.peer});
    }
    try{socket.close(1000);}catch{}
  }
  webSocketError(socket){this.webSocketClose(socket);}
}
