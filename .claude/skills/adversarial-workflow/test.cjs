// Tests skeleton.js with fake agents, mostly its failure paths: node test.cjs skeleton.js
const fs=require('fs');const src=fs.readFileSync(process.argv[2],'utf8').replace(/^export\s+/gm,'');
const AF=Object.getPrototypeOf(async function(){}).constructor;
const parallel=fs_=>Promise.all(fs_.map(f=>Promise.resolve().then(f).catch(()=>null)));
const pipeline=(items,...st)=>Promise.all(items.map(async(it,i)=>{let v=it;try{for(const s of st)v=await s(v,it,i);return v}catch(e){console.log('  STAGE THREW',e.message);return null}}));
const P=(c,s)=>({claim:c,consequence:'x',evidence:'e',severity:s});
const V=(id,o,s='material')=>({id,outcome:o,evidence:'e',corrected_claim:'c',severity:s,origin:'this_change',cause_and_fix:'f',duplicate_of:''});
async function sc(name,h,check,source=src){const calls=[];const agent=async(p,o)=>{calls.push(o.label);return h(o.label,p)};
 const r=await new AF('agent','pipeline','parallel','phase','log','budget',source)(agent,pipeline,parallel,()=>{},()=>{},{total:null,remaining:()=>Infinity});
 let ok;try{ok=check(r,calls)}catch(e){ok=false;console.log(e)}console.log(ok?'PASS':'FAIL',name,ok?'':JSON.stringify({o:r.metrics,calls,l:r.lostDimensions}));if(!ok)process.exitCode=1}
const none={problems:[],checked:'all fine'};
(async()=>{
 await sc('nothing found: no verifier',()=>none,(r,c)=>c.length===4&&!r.confirmed.length&&!r.lostDimensions.length);
 await sc('only nits: no verifier, nits returned',l=>l.startsWith('find')?{problems:[P('n','cosmetic')],checked:'x'}:none,(r,c)=>c.length===4&&r.nits.length===2);
 await sc('serious confirmed, both sources verified',l=>/find|challenge/.test(l)?{problems:[P(l,'material')],checked:'x'}:{verdicts:['correctness','tests'].flatMap(k=>['1','2'].map(x=>V(k+'#'+x,'REAL')))},(r,c)=>r.confirmed.length===4&&c.length===5);
 const one=l=>l.startsWith('find:correctness')?{problems:[P('a','material')],checked:'x'}:null;
 await sc('two against: refuted',l=>one(l)||(/challenge|find/.test(l)?none:{verdicts:[V('correctness#1','NOT_REAL')]}),r=>r.refuted.length===1);
 await sc('second opinion disagrees: unverified',l=>one(l)||(/challenge|find/.test(l)?none:{verdicts:[V('correctness#1',l.startsWith('second')?'REAL':'NOT_REAL')]}),r=>r.unverified.length===1);
 await sc('first could not check, second confirms',l=>one(l)||(/challenge|find/.test(l)?none:{verdicts:[V('correctness#1',l.startsWith('second')?'REAL':'COULD_NOT_VERIFY')]}),r=>r.confirmed.length===1);
 await sc('verifiers die: kept as unverified',l=>one(l)||(/challenge|find/.test(l)?none:null),r=>r.unverified.length===1&&r.metrics.agents.failures.length===2);
 await sc('verifier throws: kept as unverified',l=>{const o=one(l);if(o)return o;if(/challenge|find/.test(l))return none;throw new Error('boom')},r=>r.unverified.length===1&&r.metrics.agents.failures.some(f=>f.error==='boom'));
 await sc('verdict skipped: second opinion asked',l=>one(l)||(/challenge|find/.test(l)?none:{verdicts:l.startsWith('second')?[V('correctness#1','REAL')]:[]}),r=>r.confirmed.length===1);
 await sc('finder dies, challenge still runs',l=>l.startsWith('find')?null:l.startsWith('challenge')?{problems:[P('m','material')],checked:'x'}:{verdicts:['correctness','tests'].map(k=>V(k+'#1','REAL'))},r=>r.confirmed.length===2&&!r.lostDimensions.length);
 const two=s=>l=>l.startsWith('find:correctness')?{problems:[P('a',s),P('n','cosmetic')],checked:'x'}:/challenge|find/.test(l)?none:null;
 await sc('blocking confirmed gets a second opinion',l=>two('blocking')(l)||{verdicts:[V('correctness#1','REAL','blocking')]},(r,c)=>c.includes('second-opinion')&&r.confirmed.length===1);
 await sc('underrated nit is raised',l=>two('material')(l)||{verdicts:[V('correctness#1','REAL'),V('correctness#2','REAL')]},r=>r.confirmed.length===2&&r.nits.length===0&&r.metrics.nitsRaised===1);
 await sc('nit verdict that stays cosmetic is ignored',l=>two('material')(l)||{verdicts:[V('correctness#1','REAL'),V('correctness#2','REAL','cosmetic')]},r=>r.confirmed.length===1&&r.nits.length===1);
 await sc('many findings: still one verifier',l=>/find/.test(l)?{problems:Array.from({length:9},(_,i)=>P('p'+i,'material')),checked:'x'}:/challenge/.test(l)?none:{verdicts:['correctness','tests'].flatMap(k=>Array.from({length:9},(_,i)=>V(k+'#'+(i+1),'REAL')))},(r,c)=>r.confirmed.length===18&&c.filter(x=>x==='verify').length===1);
 const W=(id,o,s,d)=>({...V(id,o,s),duplicate_of:d||''});
 const A=l=>/find|challenge/.test(l);
 await sc('A one demotion vote is not enough',l=>one(l)||(A(l)?none:{verdicts:l.startsWith('second')?[]:[W('correctness#1','REAL','cosmetic')]}),r=>r.confirmed[0].severity==='material'&&r.metrics.secondOpinions.asked===1&&r.confirmed[0].secondOpinionMissing);
 await sc('A2 two demotion votes demote',l=>one(l)||(A(l)?none:{verdicts:[W('correctness#1','REAL','cosmetic')]}),r=>r.confirmed[0].severity==='cosmetic');
 await sc('C the higher severity wins',l=>two('blocking')(l)||{verdicts:[W('correctness#1','REAL',l.startsWith('second')?'cosmetic':'blocking')]},r=>r.confirmed[0].severity==='blocking');
 await sc('B blocking without second opinion is marked',l=>two('blocking')(l)||(l.startsWith('second')?null:{verdicts:[W('correctness#1','REAL','blocking')]}),r=>r.confirmed[0].secondOpinionMissing===true);
 await sc('H dead verifier: nits not claimed as reviewed',l=>two('material')(l)||null,r=>r.unverified.length===1&&r.nitsReviewed===false);
 await sc('duplicates between dimensions',l=>l.startsWith('find')?{problems:[P('a','material')],checked:'x'}:A(l)?none:{verdicts:[V('correctness#1','REAL'),W('tests#1','REAL','material','correctness#1')]},r=>r.metrics.duplicates===1);
 {let said=null;await sc('I fallback is not told about an earlier reviewer and sees the nits',(l,p)=>{const o=two('material')(l);if(o!==null||A(l))return o;if(l.startsWith('verify'))return null;said=p;return{verdicts:[V('correctness#1','REAL')]}},r=>r.confirmed.length===1&&!said.includes('Another reviewer looked')&&said.includes('RATED COSMETIC: ['))}
 await sc('E verdict without corrected_claim',l=>one(l)||(A(l)?none:{verdicts:[{id:'correctness#1',outcome:'REAL',severity:'material',evidence:'e'}]}),r=>r.confirmed.length===1&&r.confirmed[0].claim==='a');
 await sc('F finder without problems',l=>l.startsWith('find')?{checked:'x'}:A(l)?none:null,(r,c)=>c.length===4&&!r.lostDimensions.length);
 await sc('G duplicates: mutual, unknown and self',l=>l.startsWith('find:correctness')?{problems:['a','b','c','d'].map(x=>P(x,'material')),checked:'x'}:A(l)?none:{verdicts:[W('correctness#1','REAL','material','correctness#2'),W('correctness#2','REAL','material','correctness#1'),W('correctness#3','REAL','material','nope'),W('correctness#4','REAL','material','correctness#4')]},r=>r.confirmed.map(f=>f.duplicateOf).join()===',correctness#1,,'&&r.metrics.duplicates===1);
 await sc('J a disproved nit says so',l=>two('material')(l)||{verdicts:[V('correctness#1','REAL'),V('correctness#2','NOT_REAL')]},r=>r.nits.length===1&&r.nits[0].disproved);
 await sc('M confirmed is no duplicate of a refuted one',l=>l.startsWith('find:correctness')?{problems:[P('a','material'),P('b','material')],checked:'x'}:A(l)?none:{verdicts:[V('correctness#1','NOT_REAL'),W('correctness#2','REAL','material','correctness#1')]},r=>r.refuted.length===1&&r.confirmed[0].duplicateOf==='');
 await sc('N fallback verifier can raise a nit',l=>two('material')(l)||(l==='verify'?null:{verdicts:[V('correctness#1','REAL'),V('correctness#2','REAL')]}),r=>r.confirmed.length===2&&r.nitsReviewed&&r.metrics.nitsRaised===1);
 await sc('O twice: a confirmed finding still gets a second opinion',l=>one(l)||(A(l)?none:{verdicts:[V('correctness#1','REAL')]}),(r,c)=>c.includes('second-opinion')&&r.confirmed[0].votes.length===2,src.replace("key: 'correctness',","key: 'correctness', twice: true,"));
 await sc('P correction and origin are passed on',l=>one(l)||(A(l)?none:{verdicts:[V('correctness#1','REAL')]}),(r,c)=>!c.includes('second-opinion')&&r.confirmed[0].claim==='c'&&r.confirmed[0].originalClaim==='a'&&r.confirmed[0].origin==='this_change');
 for(const [n,d] of [['equal keys',"[{ key: 'a', prompt: 'x' }, { key: 'a', prompt: 'y' }]"],['no dimensions','[]']]){let e;const s=src.replace(/const DIMENSIONS = \[[^]*?\n\]/,'const DIMENSIONS = '+d);try{await new AF('agent','pipeline','parallel','phase','log','budget',s)(()=>none,pipeline,parallel,()=>{},()=>{},{})}catch(x){e=x}const ok=/DIMENSIONS needs/.test(e&&e.message);console.log(ok?'PASS':'FAIL','Q refused:',n);if(!ok)process.exitCode=1}
 await sc('everything dies: dimensions reported lost',()=>null,r=>r.lostDimensions.length===2);
})()
