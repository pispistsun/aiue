import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = { "Access-Control-Allow-Origin":"*", "Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods":"POST, OPTIONS" };
const json = (body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{...cors,"Content-Type":"application/json"}});
const supabaseUrl=Deno.env.get("SUPABASE_URL")!;
const serviceKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const admin=createClient(supabaseUrl,serviceKey);
const alphabet=[..."あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわをんー"];
const cardCount=20;
function normalizeCardAnswer(value:string){
 const small:any={ぁ:"あ",ぃ:"い",ぅ:"う",ぇ:"え",ぉ:"お",ゃ:"や",ゅ:"ゆ",ょ:"よ",ゕ:"か",ゖ:"け",っ:"つ",ゎ:"わ"};
 let normalized=String(value||"").normalize("NFKC").normalize("NFD")
  .replace(/[\u3099\u309A\u309B]/g,"").normalize("NFC");
 return [...normalized].map(c=>{
  if(c==="ゔ")return "う";
  if(c>= "\u30A1"&&c<="\u30F6")return String.fromCharCode(c.charCodeAt(0)-0x60);
  return small[c]||c;
 }).join("").normalize("NFC").split("").map(c=>small[c]||c).join("");
}

Deno.serve(async req=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
 try{
  const auth=req.headers.get("Authorization")||"";
  const token=auth.replace(/^Bearer\s+/i,"");
  if(!token)return json({error:"ログイン情報がありません。"},401);
  const {data:userData,error:userErr}=await admin.auth.getUser(token);
  if(userErr||!userData.user)return json({error:"認証に失敗しました。"},401);
  const uid=userData.user.id;
  const b=await req.json(); const action=b.action;
  const code=String(b.room_code||"").toUpperCase();
  const fail=(m:string)=>json({error:m},400);

  async function getRoom(){
   const {data,error}=await admin.from("aiue_rooms").select("*").eq("room_code",code).maybeSingle();
   if(error||!data)throw new Error("部屋が見つかりません。");
   const {data:players,error:pe}=await admin.from("aiue_players").select("*").eq("room_code",code).order("joined_at");
   if(pe)throw pe;
   return {room:data,players:players||[]};
  }
  function view(room:any,players:any[]){
   return {topic:room.topic,status:room.status,turn_user_id:room.turn_user_id,turn_count:room.turn_count,pending:room.pending,message:room.message,
    turn_index:players.findIndex(p=>p.user_id===room.turn_user_id),
    players:players.map(p=>{
     const answer=[...(p.answer||"")];
     return {id:p.user_id,nickname:p.nickname,alive:p.alive,opened:p.opened||[],has_answer:!!p.answer,
      ...(room.status==="playing"&&p.user_id===uid?{private_letters:answer}:{}),
      visible_letters:Array.from({length:cardCount},(_,i)=>((p.opened||[]).includes(i))?answer[i]??null:null)};
    })};
  }
  async function response(room:any,players:any[]){return json({state:view(room,players)});}
  async function saveRoom(patch:any){const {error}=await admin.from("aiue_rooms").update({...patch,updated_at:new Date().toISOString()}).eq("room_code",code);if(error)throw error;}

  if(action==="create_room"){
   const nick=String(b.nickname||"プレイヤー").slice(0,12);
   let roomCode="";
   for(let i=0;i<8;i++){roomCode=Math.random().toString(36).slice(2,8).toUpperCase();const {data}=await admin.from("aiue_rooms").select("room_code").eq("room_code",roomCode).maybeSingle();if(!data)break}
   const {error:re}=await admin.from("aiue_rooms").insert({room_code:roomCode,host_user_id:uid});
   if(re)throw re;
   const {error:pe}=await admin.from("aiue_players").insert({room_code:roomCode,user_id:uid,nickname:nick});
   if(pe)throw pe;
   const {room,players}=await getRoomFor(roomCode);return json({room_code:roomCode,state:view(room,players)});
  }
  if(!code)return fail("部屋コードを入力してください。");
  if(action==="join_room"){
   const {room,players}=await getRoom();
   if(room.status!=="lobby")return fail("この部屋では参加受付が終了しています。");
   if(!players.some(p=>p.user_id===uid)){
    if(players.length>=8)return fail("参加人数の上限（8人）です。");
    const {error}=await admin.from("aiue_players").insert({room_code:code,user_id:uid,nickname:String(b.nickname||"プレイヤー").slice(0,12)});
    if(error)throw error;
   }
   const fresh=await getRoom();return response(fresh.room,fresh.players);
  }
  let {room,players}=await getRoom();
  const me=players.find(p=>p.user_id===uid);
  if(!me) return fail("この部屋の参加者ではありません。");
  const host=room.host_user_id===uid;
  if(action==="sync")return response(room,players);
  if(action==="set_topic"){
   if(!host||room.status!=="lobby")return fail("お題を設定できるのは待機室のホストだけです。");
   await saveRoom({topic:String(b.topic||"自由なお題").slice(0,60)});({room,players}=await getRoom());return response(room,players);
  }
  if(action==="set_answer"){
   if(room.status!=="lobby")return fail("答えの登録期間は終了しています。");
   const a=normalizeCardAnswer(b.answer);
   const chars=[...a];
   if(chars.length<2||chars.length>20||chars.some(c=>!alphabet.includes(c)))return fail("日本語を入力してください（カードでは50音と長音に変換されます）。");
   const {error}=await admin.from("aiue_players").update({answer:a,opened:[],alive:true}).eq("room_code",code).eq("user_id",uid);if(error)throw error;
   ({room,players}=await getRoom());return response(room,players);
  }
  if(action==="start"){
   if(!host||room.status!=="lobby")return fail("開始できるのはホストだけです。");
   if(players.length<2||players.some(p=>!p.answer))return fail("2人以上で、全員の答え登録が必要です。");
   await saveRoom({status:"playing",turn_user_id:players[0].user_id,turn_count:1,message:"ゲーム開始！"});({room,players}=await getRoom());return response(room,players);
  }
  if(action==="attack"){
   if(room.status!=="playing"||room.pending)return fail("現在は攻撃できません。");
   if(room.turn_user_id!==uid)return fail("あなたの手番ではありません。");
   const letter=String(b.letter||"");
   if(!alphabet.includes(letter))return fail("ひらがな一文字を選んでください。");
   const targets:any={};let hit=false;
   for(const p of players){if(p.user_id===uid||!p.alive)continue;
    const indexes=[...p.answer].map((c,i)=>c===letter&&!(p.opened||[]).includes(i)?i:-1).filter(i=>i>=0);
    if(indexes.length){targets[p.user_id]=indexes;hit=true}
   }
   if(!hit){
    await saveRoom({pending:{letter,hit:false,targets:{},revealed:{},selected:{}},message:""});
   }else{
    await saveRoom({pending:{letter,hit:true,targets,revealed:{},selected:{}},message:""});
   }
   ({room,players}=await getRoom());return response(room,players);
  }
  if(action==="reveal"){
   if(!room.pending||room.pending.hit===false)return fail("オープン待ちの文字がありません。");
   const pid=String(b.player_id||"");const idx=Number(b.index);
   if(pid!==uid)return fail("自分の答えだけをオープンできます。");
   const targetIndexes=room.pending.targets?.[uid]||[];
   const alreadyRevealed=room.pending.revealed?.[uid]||[];
   const selected=room.pending.selected?.[uid]||[];
   if(!targetIndexes.length)return fail("このプレイヤーには選択対象がありません。");
   const own=players.find(p=>p.user_id===uid)!;
   const answer=[...(own.answer||"")];
   if(!Number.isInteger(idx)||idx<0||idx>=cardCount)return fail("カードの指定が正しくありません。");
   let opened=[...(own.opened||[])];
   let revealed=[...alreadyRevealed];
   let nextSelected=[...selected];
   if(opened.includes(idx)){
    if(!selected.includes(idx))return fail("このカードは今回の攻撃では選択されていません。");
    opened=opened.filter((x:number)=>x!==idx);
    nextSelected=selected.filter((x:number)=>x!==idx);
    revealed=targetIndexes.slice(0,nextSelected.length);
   }else{
    if(alreadyRevealed.length>=targetIndexes.length)return fail("このプレイヤーのカード選択は完了しています。");
    opened.push(idx);
    nextSelected.push(idx);
    revealed.push(targetIndexes[alreadyRevealed.length]);
   }
   const {error}=await admin.from("aiue_players").update({opened,alive:opened.length<answer.length}).eq("room_code",code).eq("user_id",uid);if(error)throw error;
   const revealedMap={...(room.pending.revealed||{}),[uid]:revealed};
   const selectedMap={...(room.pending.selected||{}),[uid]:nextSelected};
   await saveRoom({pending:{...room.pending,revealed:revealedMap,selected:selectedMap}});
   ({room,players}=await getRoom());return response(room,players);
  }
  if(action==="finish_reveals"){
   if(!room.pending)return fail("オープン処理がありません。");
   const alive=players.filter(p=>p.alive);
   if(room.pending.hit===false){
    const curIx=alive.findIndex(p=>p.user_id===room.turn_user_id);
    const next=alive[(Math.max(0,curIx)+1)%alive.length];
    await saveRoom({pending:null,turn_user_id:next.user_id,turn_count:1,message:""});
    ({room,players}=await getRoom());return response(room,players);
   }
   for(const [pid,indices] of Object.entries(room.pending.targets||{}) as any){
    const done=room.pending.revealed?.[pid]||[];
    if(indices.some((i:number)=>!done.includes(i)))return fail("対象の文字をすべてオープンしてください。");
   }
   if(alive.length<=1){
    await saveRoom({pending:null,status:"finished",message:`ゲーム終了！ ${alive[0]?.nickname||"勝者なし"} の勝利！`});
   }else if(room.turn_count===1){
    await saveRoom({pending:null,turn_count:2,message:"攻撃成功！追加ターンです。"});
   }else{
    const ix=alive.findIndex(p=>p.user_id===uid);const next=alive[(ix+1)%alive.length];
    await saveRoom({pending:null,turn_user_id:next.user_id,turn_count:1,message:"追加ターン終了。次のプレイヤーへ。"});
   }
   ({room,players}=await getRoom());return response(room,players);
  }
  if(action==="rematch"){
   if(!host||room.status!=="finished")return fail("再戦できるのは終了後のホストだけです。");
   const {error}=await admin.from("aiue_players").update({answer:null,opened:[],alive:true}).eq("room_code",code);if(error)throw error;
   await saveRoom({status:"lobby",turn_user_id:null,turn_count:1,pending:null,message:"再戦準備中。全員が答えを再登録してください。"});
   ({room,players}=await getRoom());return response(room,players);
  }
  return fail("不明な操作です。");
 }catch(e){
  console.error("GAME_FUNCTION_ERROR", JSON.stringify({
    message: (e && typeof e === "object" && "message" in e) ? String((e as any).message) : String(e),
    code: (e && typeof e === "object" && "code" in e) ? String((e as any).code) : undefined,
    details: (e && typeof e === "object" && "details" in e) ? String((e as any).details) : undefined,
    hint: (e && typeof e === "object" && "hint" in e) ? String((e as any).hint) : undefined
  }));
  const message = (e && typeof e === "object" && "message" in e)
    ? String((e as any).message)
    : (e instanceof Error ? e.message : "サーバーエラー");
  return json({error:message},500);
 }
});

async function getRoomFor(code:string){
 const {data:room,error}=await admin.from("aiue_rooms").select("*").eq("room_code",code).single();if(error)throw error;
 const {data:players,error:pe}=await admin.from("aiue_players").select("*").eq("room_code",code).order("joined_at");if(pe)throw pe;
 return {room,players:players||[]};
}
