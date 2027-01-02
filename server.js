const http=require('http'),crypto=require('crypto');
const {buildPreparePrompt,buildTestPrompt}=require('./prompt');
const {validatePrepared,validateTest,normalize}=require('./validate');
const PORT=process.env.PORT||3000;
const MODEL=process.env.GEMINI_MODEL||'gemini-3.5-flash-lite';
const DAILY_PER_INSTALL=+(process.env.DAILY_PER_INSTALL||5);
const DAILY_GLOBAL=+(process.env.DAILY_GLOBAL||180);
const cache=new Map(),usage=new Map(),voiceCache=new Map();let globalDay='',globalCount=0,voiceDay='',voiceCount=0;
const TTS_MODEL=process.env.GEMINI_TTS_MODEL||'gemini-2.5-flash-preview-tts';
const DAILY_VOICE=+(process.env.DAILY_VOICE||10); // free TTS quota is tiny (~10/day): recorded voice is rationed honestly
const today=()=>new Date().toISOString().slice(0,10);
function checkQuota(installId){
 if(globalDay!==today()){globalDay=today();globalCount=0;usage.clear();}
 const n=usage.get(installId||'anon')||0;
 if(n>=DAILY_PER_INSTALL||globalCount>=DAILY_GLOBAL)return false;
 usage.set(installId||'anon',n+1);globalCount++;return true;}
async function gemini(prompt,images){
 if(process.env.MOCK_GEMINI==='1')return require('./test/mock-response.json');
 const key=process.env.GEMINI_API_KEY; if(!key)throw Object.assign(new Error('GEMINI_API_KEY not set'),{code:500});
 const parts=[{text:prompt}];
 for(const img of(images||[]).slice(0,10))parts.push({inline_data:{mime_type:img.mimeType||'image/jpeg',data:img.data}});
 const r=await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`,{
  method:'POST',headers:{'Content-Type':'application/json','x-goog-api-key':key},
  body:JSON.stringify({contents:[{parts}],generationConfig:{responseMimeType:'application/json',temperature:0.2}})});
 if(r.status===429)throw Object.assign(new Error('quota'),{code:429});
 if(!r.ok)throw Object.assign(new Error('gemini '+r.status),{code:502});
 const j=await r.json();const text=j.candidates?.[0]?.content?.parts?.map(p=>p.text||'').join('')||'';
 return normalize(JSON.parse(text.replace(/^```json\s*|\s*```$/g,'')));}

function wavFromPcm(pcm,rate=24000){
 const h=Buffer.alloc(44);h.write('RIFF',0);h.writeUInt32LE(36+pcm.length,4);h.write('WAVEfmt ',8);
 h.writeUInt32LE(16,16);h.writeUInt16LE(1,20);h.writeUInt16LE(1,22);h.writeUInt32LE(rate,24);
 h.writeUInt32LE(rate*2,28);h.writeUInt16LE(2,32);h.writeUInt16LE(16,34);h.write('data',36);h.writeUInt32LE(pcm.length,40);
 return Buffer.concat([h,pcm]);}
async function geminiVoice(text,gender){
 // السماني: Charon (deep male). مودة: Kore (female). Calm, clear, slow.
 const voiceName=gender==='male'?'Charon':'Kore';
 const hash=crypto.createHash('sha256').update(voiceName+'|'+text).digest('hex');
 if(voiceCache.has(hash))return voiceCache.get(hash);
 if(voiceDay!==today()){voiceDay=today();voiceCount=0;}
 if(voiceCount>=DAILY_VOICE)throw Object.assign(new Error('voice quota'),{code:429});
 if(process.env.MOCK_GEMINI==='1'){voiceCount++;const w=wavFromPcm(Buffer.alloc(4800));voiceCache.set(hash,w);return w;}
 const key=process.env.GEMINI_API_KEY; if(!key)throw Object.assign(new Error('GEMINI_API_KEY not set'),{code:500});
 const prompt='اقرأ النص العربي التالي بصوت هادئ واضح النطق وبسرعة بطيئة مريحة، دون إضافة أو حذف أي كلمة:\n'+text;
 const r=await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${TTS_MODEL}:generateContent`,{
  method:'POST',headers:{'Content-Type':'application/json','x-goog-api-key':key},
  body:JSON.stringify({contents:[{parts:[{text:prompt}]}],
   generationConfig:{responseModalities:['AUDIO'],speechConfig:{voiceConfig:{prebuiltVoiceConfig:{voiceName}}}}})});
 if(r.status===429)throw Object.assign(new Error('voice quota'),{code:429});
 if(!r.ok)throw Object.assign(new Error('tts '+r.status),{code:502});
 const j=await r.json();const part=j.candidates?.[0]?.content?.parts?.find(x=>x.inlineData||x.inline_data);
 const d=part&&(part.inlineData||part.inline_data);
 if(!d||!d.data)throw Object.assign(new Error('tts empty'),{code:502});
 voiceCount++;
 const rate=+(String(d.mimeType||d.mime_type||'').match(/rate=(\d+)/)?.[1]||24000);
 const wav=wavFromPcm(Buffer.from(d.data,'base64'),rate);
 voiceCache.set(hash,wav);return wav;}
const QUEUE_MSG='اكتمل تجهيز اليوم، محاضرتك في الطابور وتتجهز بكرة';
function send(res,code,obj){res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'Content-Type','Access-Control-Allow-Methods':'POST,GET,OPTIONS'});res.end(JSON.stringify(obj));}
const server=http.createServer(async(req,res)=>{
 if(req.method==='OPTIONS')return send(res,204,{});
 if(req.url==='/health')return send(res,200,{ok:true,service:'fahm-engine',model:MODEL});
 if(req.method!=='POST'||!['/prepare','/test','/voice'].includes(req.url))return send(res,404,{error:'not found'});
 let body='';for await(const c of req){body+=c;if(body.length>25e6)return send(res,413,{error:'too large'});}
 let data;try{data=JSON.parse(body||'{}')}catch{return send(res,400,{error:'bad json'})}
 try{
  if(req.url==='/prepare'){
   const {lectureText,images,stage,gender,subject,lectureTitle,installId}=data;
   if(!lectureText&&!(images&&images.length))return send(res,400,{error:'lecture required'});
   if(images&&images.length>10)return send(res,400,{error:'max 10 images'});
   const hash=crypto.createHash('sha256').update(JSON.stringify({lectureText,stage,subject,lectureTitle,imgs:(images||[]).map(i=>crypto.createHash('sha256').update(i.data||'').digest('hex'))})).digest('hex');
   if(cache.has(hash))return send(res,200,{...cache.get(hash),cached:true});
   if(!checkQuota(installId))return send(res,429,{error:QUEUE_MSG,queued:true});
   let out=await gemini(buildPreparePrompt({lectureText,stage,gender,subject,lectureTitle,hasImages:!!(images&&images.length)}),images);
   let errs=validatePrepared(out);
   if(errs.length){ // retry once asking to fix missing points/coverage
     out=await gemini(buildPreparePrompt({lectureText,stage,gender,subject,lectureTitle,hasImages:!!(images&&images.length)})+`\nتنبيه: محاولتك السابقة ناقصة (${errs.join('; ')}). أعد الإخراج كاملاً وغطِّ كل نقطة.`,images);
     errs=validatePrepared(out);}
   if(errs.length)return send(res,502,{error:'لم يكتمل التجهيز، حاول مرة أخرى',details:errs});
   cache.set(hash,out);return send(res,200,{...out,cached:false});}
  if(req.url==='/voice'){
   const {steps,teacherGender}=data;
   if(!Array.isArray(steps)||!steps.length)return send(res,400,{error:'steps required'});
   const audios={};let quotaHit=false;
   for(const st of steps.slice(0,30)){
     if(!st||!st.key||!st.text)continue;
     try{const wav=await geminiVoice(String(st.text).slice(0,1200),teacherGender==='male'?'male':'female');
       audios[st.key]={mime:'audio/wav',data:wav.toString('base64')};}
     catch(e){if(e.code===429){quotaHit=true;break;} /* one bad clip: skip, device TTS covers it */}}
   const generated=Object.keys(audios).length;
   return send(res,200,{audios,generated,requested:Math.min(steps.length,30),quotaHit,
     note:quotaHit?'اكتمل صوت اليوم المسجل المجاني، باقي النقاط بصوت الجهاز لحد بكرة':(generated?'':'ما اتولد صوت مسجل، النقاط بصوت الجهاز')});}
  // /test
  const {points,stage,gender,installId}=data;
  if(!points)return send(res,400,{error:'points required'});
  if(!checkQuota(installId))return send(res,429,{error:QUEUE_MSG,queued:true});
  let out=await gemini(buildTestPrompt({points,stage,gender}));
  if(validateTest(out.test).length)out=await gemini(buildTestPrompt({points,stage,gender})+'\nأعد الإخراج: سؤالان على الأقل من كل نوع.');
  if(validateTest(out.test).length)return send(res,502,{error:'لم يكتمل توليد الاختبار، حاول مرة أخرى'});
  return send(res,200,out);
 }catch(e){ if(e.code===429)return send(res,429,{error:QUEUE_MSG,queued:true});
  return send(res,e.code||500,{error:'حدث خطأ في التجهيز، حاول مرة أخرى'});}});
if(require.main===module)server.listen(PORT,()=>console.log('fahm-engine on',PORT));
module.exports={server};
