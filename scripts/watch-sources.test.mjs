import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {select,check,inspect,beijingDate,relevant} from './watch-sources.mjs';
import {render} from './watch-summary.mjs';

const cfg = JSON.parse(readFileSync(new URL('../data/watch-targets.json',import.meta.url)));
const soet = cfg.targets.find(t=>t.id==='soet-masters');
const chsi = cfg.targets.find(t=>t.id==='chsi-tj');
const regular = cfg.targets.find(t=>t.id==='cdgdc');
const page = '可正常读取的官方页面正文。'.repeat(5);
const list = (num=1) => page+'<a href="/zh-hans/article/'+num+'"><time>2027-03-01</time>硕士研究生复试名单</a>';
const run = (job,state,fetch) => check({...cfg,targets:[job],schoolWatch:{...cfg.schoolWatch,sites:[]}},state,'all',fetch,'2027-03-01');
const fail = async () => {throw Error('HTTP 412');};

test('北京时间跨月、当季高校、重点补查和手动全量',()=>{
  assert.equal(beijingDate(new Date('2027-01-31T16:01:00Z')), '2027-02-01');
  assert.equal(select(cfg,12,'all').length,cfg.targets.length+cfg.schoolWatch.sites.length);
  for (const m of [2,3,4]) {
    assert.equal(select(cfg,m,'season').filter(j=>j.id.startsWith('school:')).length,cfg.schoolWatch.sites.length);
    assert.ok(select(cfg,m,'season').some(j=>j.id===chsi.id));
  }
  assert.ok(select(cfg,12,'focus').every(j=>j.critical));
  assert.ok(select(cfg,1,'season').some(j=>j.id==='school:中山大学'));
  assert.ok(!select(cfg,1,'season').some(j=>j.id==='school:清华大学'));
});
test('院级公告无需专业代码，排除往年与单独推免',()=>{
  for (const s of ['硕士研究生复试安排','初试成绩复核','调剂公告','统考名额调整','拟录取公示','085400']) assert.ok(relevant(s,cfg));
  for (const s of [(cfg.admissionYear-1)+'年调剂','接收推免生复试名单','博士复试','推荐免试待录取名单']) assert.ok(!relevant(s,cfg));
});
test('首页假成功、栏目改版与缺关键标志均按失败处理',()=>{
  assert.throws(()=>inspect('<title>安全验证</title>'+page,soet,cfg));
  assert.throws(()=>inspect(page,soet,cfg));
  assert.throws(()=>inspect(page,chsi,cfg));
});
test('首次核对、附件换链、公告换链和不变不打扰',async()=>{
  const state={};
  const get=(id,filename)=>async (_,detail)=> detail ? page+'<a href="/'+filename+'">附件</a>' : list(id);
  const first=await run(soet,state,get(1,'a.pdf'));
  assert.equal(first.baselines,1);
  assert.match(render(first,'run').issue.body,/硕士研究生复试名单/);
  assert.equal(render(await run(soet,state,get(1,'a.pdf')),'run').issue,null);
  assert.equal((await run(soet,state,get(1,'b.pdf'))).changed,1);
  assert.equal((await run(soet,state,get(2,'b.pdf'))).changed,1);
});
test('详情失败仍报告新名单，保留原指纹，恢复后补查',async()=>{
  const state={};
  const r=await run(soet,state,async (_,detail)=>detail?fail():list());
  assert.equal(r.failed,1);
  assert.match(render(r,'run').issue.body,/HTTP 412/);
  assert.equal(r.rows[0].notices.length,1);
  const ok=await run(soet,state,async (_,detail)=>detail?page:list());
  assert.ok(ok.rows[0].recovered);
  assert.equal(ok.changed,1);
});
test('重点首次、普通连续两次提醒，重复故障去重，恢复后计数归零',async()=>{
  for (const item of [regular,soet]) {
    const state={};
    const load=async(_,detail)=>item.list && !detail?list():page;
    await run(item,state,load);
    const hash=state[item.id].hash;
    const a=await run(item,state,fail);
    const b=await run(item,state,fail);
    assert.equal(!!render(a,'run').issue,!!item.critical);
    assert.equal(!!render(b,'run').issue,!item.critical);
    assert.equal(render(await run(item,state,fail),'run').issue,null);
    assert.equal(state[item.id].hash,hash);
    await run(item,state,load);
    assert.ok(!state[item.id].failures);
  }
});
test('普通页面文本相同也能发现链接变化',async()=>{
  const state={};
  for (const num of [1,2]) assert.equal((await run(regular,state,async()=>list(num))).changed,num-1);
});
test('失败复查跨季节，只查失败来源，恢复后清空',async()=>{
  const state = {[chsi.id]:{failures:1}};
  const visited=[];
  const visit=async url=>{visited.push(url);return page+'调剂服务系统';};
  const r=await check(cfg,state,'failed',visit,'2026-12-28');
  assert.equal(r.checked,1);
  assert.equal(r.failed,0);
  assert.ok(r.rows[0].recovered);
  assert.deepEqual(visited,[chsi.url]);
  assert.equal((await check(cfg,state,'failed',visit,'2026-12-28')).checked,0);
});
test('模拟连接超时后用 IPv4 读取测试服务器，确认成功响应可解析',async t=>{
  const {createServer} = await import('node:http');
  const server=createServer((req,res)=>res.end(page));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  t.mock.method(globalThis,'fetch',async()=>{throw Error('ETIMEDOUT');});
  const item={...regular,url:'http://127.0.0.1:'+server.address().port+'/'};
  const r=await run(item,{},undefined);
  assert.deepEqual(r.rows[0].errors,[]);
  assert.equal(r.baselines,1);
});
