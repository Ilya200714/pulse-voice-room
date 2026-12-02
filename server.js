const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const WebSocket = require("ws");

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const rooms = new Map();
const clients = new Set();

function id(){ return crypto.randomBytes(5).toString("hex"); }
function send(ws, data){ if(ws.readyState===WebSocket.OPEN) ws.send(JSON.stringify(data)); }
function roomPeers(room){ return [...(rooms.get(room)?.members.values() || [])]; }
function safeName(v, fallback="Гость"){ return String(v||fallback).trim().slice(0,24)||fallback; }
function cleanRoom(v){ return String(v||"").trim().toUpperCase().replace(/[^A-Z0-9_-]/g,"").slice(0,24); }
function publicUser(c){ return {id:c.id,name:c.name,avatar:c.avatar,channel:c.channel,muted:c.muted,admin:c.admin,screen:!!c.screen}; }
function broadcast(room, data, except=null){ for(const c of roomPeers(room)) if(c!==except) send(c.ws,data); }
function updateRoom(room){ broadcast(room,{type:"roster",users:roomPeers(room).map(publicUser),channels:[...room.channels]}); }
function removeClient(c, reason="left"){
  if(!c.room) return;
  const room=rooms.get(c.room);
  if(room){
    room.members.delete(c.id);
    broadcast(room,{type:"system",text:`${c.name} ${reason==="kicked"?"исключён": "вышел из комнаты"}.`});
    if(room.members.size===0) rooms.delete(c.room);
    else {
      if(c.admin){ const next=roomPeers(room)[0]; next.admin=true; broadcast(room,{type:"system",text:`${next.name} теперь администратор комнаты.`}); }
      updateRoom(room.name);
    }
  }
  c.room=null;
}
const server=http.createServer((req,res)=>{
  let p=decodeURIComponent(new URL(req.url,`http://${req.headers.host}`).pathname);
  if(p==="/")p="/index.html";
  const f=path.join(ROOT,p);
  if(!f.startsWith(ROOT)){res.writeHead(403);return res.end("Forbidden");}
  fs.readFile(f,(e,d)=>{
    if(e){res.writeHead(404);return res.end("Not found");}
    const ext=path.extname(f);
    res.writeHead(200,{"Content-Type":({".html":"text/html; charset=utf-8",".js":"text/javascript",".css":"text/css",".json":"application/json"}[ext]||"application/octet-stream"),"Cache-Control":"no-store"});
    res.end(d);
  });
});
const wss=new WebSocket.Server({server});
wss.on("connection",ws=>{
  const c={ws,id:id(),name:"Гость",avatar:"",room:null,channel:"Основной",muted:false,admin:false,screen:false};
  clients.add(c);
  ws.on("message",raw=>{
    let m;try{m=JSON.parse(raw)}catch{return}
    if(m.type==="join"){
      if(c.room)return;
      const roomName=cleanRoom(m.room);
      if(!roomName)return send(ws,{type:"error",message:"Код комнаты: латинские буквы и цифры"});
      c.name=safeName(m.name);c.avatar=String(m.avatar||"").slice(0,300);c.channel=safeName(m.channel,"Основной");
      let room=rooms.get(roomName);
      if(!room){room={name:roomName,members:new Map(),channels:new Set(["Основной","Игры","AFK"]),created:Date.now()};rooms.set(roomName,room);c.admin=true;}
      else if(room.members.size>=20)return send(ws,{type:"error",message:"В комнате уже максимум 20 участников"});
      c.room=roomName;room.members.set(c.id,c);
      send(ws,{type:"joined",id:c.id,room:roomName,admin:c.admin,users:roomPeers(room).filter(x=>x!==c).map(publicUser),channels:[...room.channels]});
      broadcast(roomName,{type:"peer-joined",user:publicUser(c)},c);
      broadcast(roomName,{type:"system",text:`${c.name} подключился.`},c);
      updateRoom(roomName);return;
    }
    if(!c.room)return;
    const room=rooms.get(c.room);if(!room)return;
    if(["offer","answer","ice"].includes(m.type)){
      const target=room.members.get(String(m.to));if(target)send(target.ws,{...m,from:c.id,name:c.name});return;
    }
    if(m.type==="chat"){
      const text=String(m.text||"").trim().slice(0,1200);if(!text)return;
      const item={type:"chat",id:id(),from:c.id,name:c.name,avatar:c.avatar,text,at:Date.now()};
      broadcast(c.room,item);return;
    }
    if(m.type==="channel"){
      c.channel=safeName(m.channel,"Основной");broadcast(c.room,{type:"system",text:`${c.name} перешёл в канал «${c.channel}».`},c);updateRoom(c.room);return;
    }
    if(m.type==="mute"){c.muted=!!m.muted;updateRoom(c.room);return;}
    if(m.type==="screen"){c.screen=!!m.active;updateRoom(c.room);return;}
    if(m.type==="admin"){
      if(!c.admin)return send(ws,{type:"error",message:"Только администратор может это сделать"});
      const target=room.members.get(String(m.target));if(!target||target===c)return;
      if(m.action==="kick"){send(target.ws,{type:"kicked"});removeClient(target,"kicked");updateRoom(c.room);}
      if(m.action==="transfer"){c.admin=false;target.admin=true;broadcast(c.room,{type:"system",text:`Администратор теперь ${target.name}.`});updateRoom(c.room);}
      return;
    }
  });
  ws.on("close",()=>{removeClient(c);clients.delete(c)});
});
server.listen(PORT, "0.0.0.0", ()=>console.log(`VoiceRoom v2 listening on ${PORT}`));
