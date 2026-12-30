const http=require('http'),crypto=require('crypto');
const {buildPreparePrompt,buildTestPrompt}=require('./prompt');
const {validatePrepared,validateTest,normalize}=require('./validate');
const PORT=process.env.PORT||3000;
const MODEL=process.env.GEMINI_MODEL||'gemini-3.5-flash-lite';
const DAILY_PER_INSTALL=+(process.env.DAILY_PER_INSTALL||5);
const DAILY_GLOBAL=+(process.env.DAILY_GLOBAL||180);
const cache=new Map(),usage=new Map();let globalDay='',globalCount=0;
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
const QUEUE_MSG='اكتمل تجهيز اليوم، محاضرتك في الطابور وتتجهز بكرة';
function send(res,code,obj){res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'Content-Type','Access-Control-Allow-Methods':'POST,GET,OPTIONS'});res.end(JSON.stringify(obj));}
const server=http.createServer(async(req,res)=>{
 if(req.method==='OPTIONS')return send(res,204,{});
 if(req.url==='/health')return send(res,200,{ok:true,service:'fahm-engine',model:MODEL});
 if(req.method!=='POST'||!['/prepare','/test'].includes(req.url))return send(res,404,{error:'not found'});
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
