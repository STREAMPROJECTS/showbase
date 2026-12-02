import type {IncomingMessage,ServerResponse} from "node:http";
import {createPlatform} from "../apps/platform/http.js";
import {catalog} from "../apps/platform/catalog.js";

export const config={api:{bodyParser:false}};
let platform:ReturnType<typeof createPlatform>|undefined;
export default async function api(req:IncomingMessage,res:ServerResponse){
 const origin=process.env.SHOWBASE_PLATFORM_ORIGIN,url=process.env.SUPABASE_URL,publishableKey=process.env.SUPABASE_PUBLISHABLE_KEY;
 if(!origin || !origin.startsWith("https://") || !url || !publishableKey){
  if (req.method === "GET" && req.url?.split("?")[0] === "/api/catalog") {
   res.writeHead(200, {"Content-Type":"application/json; charset=utf-8","Cache-Control":"public, max-age=60"}).end(JSON.stringify({games:catalog}));
   return;
  }
  res.writeHead(503,{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}).end(JSON.stringify({error:"Центральная платформа не настроена."}));
  return;
 }
 platform??=createPlatform({origin,supabase:{url,publishableKey}});
 await platform.handle(req,res);
}
