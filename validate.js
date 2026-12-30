const TYPES=['صح/خطأ','ضع دائرة','أذكر','عرّف'];
function validatePrepared(d){
 const errs=[];
 if(!d||!Array.isArray(d.points)||!d.points.length)errs.push('points missing');
 (d?.points||[]).forEach((p,i)=>{for(const k of['original','explanation','example','examQuestion','shortAnswer'])if(!p[k]||!String(p[k]).trim())errs.push(`point ${i} missing ${k}`);});
 if(!Array.isArray(d?.coverage)||d.coverage.length<(d?.points||[]).length)errs.push('coverage incomplete');
 if((d?.coverage||[]).some(c=>c.covered!==true))errs.push('uncovered point');
 errs.push(...validateTest(d?.test));
 return errs;}
function validateTest(t){
 const errs=[]; if(!Array.isArray(t)||!t.length)return['test missing'];
 for(const type of TYPES)if(t.filter(q=>q.type===type).length<2)errs.push(`test needs 2x ${type}`);
 t.forEach((q,i)=>{if(!q.question||!q.modelAnswer)errs.push(`q ${i} incomplete`);
  if(q.type==='ضع دائرة'&&(!Array.isArray(q.options)||q.options.length<3||!q.options.includes(q.answer)))errs.push(`q ${i} options/answer`);
  if(q.type==='صح/خطأ'&&!['صح','خطأ'].includes(q.answer))errs.push(`q ${i} tf answer`);});
 return errs;}
function normalize(d){ // MCQ answer may be a letter (ب) while options are "ب) WAN"
 for(const q of(d?.test||[])){if(q.type==='ضع دائرة'&&Array.isArray(q.options)&&!q.options.includes(q.answer)){
  const m=q.options.find(o=>o.trim().startsWith(String(q.answer).trim())); if(m)q.answer=m;}}
 return d;}
module.exports={validatePrepared,validateTest,normalize,TYPES};
