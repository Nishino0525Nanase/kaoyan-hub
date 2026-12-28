// node scripts/watch-sources.mjs [--all | --focus | --failed] [--json] [--dry-run]
// 变更是正常结果。抓取不完整退出 2；CI 用 --ci 先通知和保存，再按报告判定。
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const file = name => new URL('../' + name, import.meta.url);
const read = name => JSON.parse(readFileSync(file(name), 'utf8'));
const digest = s => createHash('sha256').update(s).digest('hex').slice(0, 16);
const unique = a => [...new Set(a)];

export function beijingDate(now = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Shanghai'}).format(now);
}

export function select(cfg, month, mode) {
  const sw = cfg.schoolWatch;
  const schools = sw.sites.map(s => ({
    id: 'school:' + s.school, name: s.school, url: s.url, list: s.list,
    critical: s.critical, season: s.critical ? undefined : sw.season,
    why: s.critical ? '中山大学校级招生通知' : '学校研招动态', keywords: sw.keywords
  }));
  return [...cfg.targets, ...schools].filter(t => mode === 'all' ||
    ((!t.season || t.season.includes(month)) && (mode !== 'focus' || t.critical)))
    .map(t => ({...t, critical: !!t.critical,
      keywords: unique([...(t.keywords || []), ...cfg.admissionKeywords])}))
    .sort((a,b) => Number(b.critical) - Number(a.critical));
}

const clean = html => html.replace(/<script[\s\S]*?<\/script>/gi, ' ')
  .replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ');
const plain = s => s.replace(/<[^>]+>/g, ' ')
  .replace(/\d{4}-\d{2}-\d{2}\s*\d{2}:\d{2}(:\d{2})?/g, ' ').replace(/\s+/g, ' ').trim();
const attr = (s,key) => s.match(new RegExp('\\s'+key+'\\s*=\\s*(?:"([^"]*)"|\\x27([^\\x27]*)\\x27|([^\\s>]+))','i'))
  ?.slice(1).find(v => v !== undefined)?.replace(/&amp;/gi,'&') || '';

function links(html, base) {
  const result = [];
  for (const [,attrs,inner] of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
    const href = attr(attrs, 'href').trim();
    if (!href || href.startsWith('#')) continue;
    let u;
    try { u = new URL(href, base); } catch { continue; }
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) continue;
    const title = (attr(attrs, 'title') || plain(inner)).replace(/^\d{4}[-./]\d{1,2}[-./]\d{1,2}\s*/, '').trim();
    result.push({title, url: u.href});
  }
  return result;
}

const articlePath = {
  sysu: /^\/zsw\/(article|node)\/\d+\/?$/,
  soet: /^\/zh-hans\/(article|node)\/\d+\/?$/,
  gd: /^\/yjsks\/content\/post_\d+\.html$/,
  chsi: /^\/kyzx\/[^/]+\/\d{6}\/\d{8}\/\d+\.html$/
};

export function relevant(title, cfg) {
  const s = title.replace(/\s+/g,'');
  const years = s.match(/20\d{2}(?=年|级|届)/g);
  if (years && !years.includes(String(cfg.admissionYear))) return false;
  if (/推免|免试|推荐优秀|直博|博士|港澳台|少数民族|退役大学生|专项计划|夏令营/.test(s)
    && !/统考|普通计划|全国硕士研究生招生考试/.test(s)) return false;
  return cfg.admissionKeywords.some(k => s.includes(k));
}

export function inspect(raw, job, cfg) {
  const html = clean(raw);
  const text = plain(html);
  const anchors = links(html, job.url);
  if (text.length < 40 || /<title[^>]*>\s*(?:403|404|访问受限|网站防火墙|安全验证|黑名单页面|Just a moment|Access Denied|页面不存在)/i.test(html)
    || (!anchors.length && /验证码|访问异常|访问验证|enable javascript|请开启.{0,8}脚本/i.test(text))) {
    throw Error('正文为空、异常或需要验证');
  }
  if (job.expect && !text.includes(job.expect)) throw Error('页面缺少标志内容：' + job.expect);
  const hits = (job.keywords || []).filter(k => text.includes(k));
  const hash = digest(text);
  const linkHash = digest(unique(anchors.map(a => a.url)).sort().join('\n'));
  if (!job.list) return {hash, linkHash, hits};
  const origin = new URL(job.url).origin;
  const articles = anchors.filter(a => {
    const u = new URL(a.url);
    return a.title && u.origin === origin && articlePath[job.list].test(u.pathname);
  });
  if (!articles.length) throw Error('未找到公告链接，请核查栏目结构或验证页');
  const notices = Object.fromEntries(articles.filter(a => {
    const pathYear = new URL(a.url).pathname.match(/\/(20\d{2})\d{4}\//)?.[1];
    return !(pathYear && Number(pathYear) < cfg.admissionYear - 1) && relevant(a.title,cfg);
  }).map(a => [a.url,{title:a.title}]));
  return {hash, linkHash, hits, notices};
}

const userAgent = 'kaoyan-hub-watch/2.0 (+https://github.com/Nishino0525Nanase/kaoyan-hub)';
const run = promisify(execFile);

// For a transport failure try IPv4 once with an independent connection timeout.
// Do not use this path for access denials, certificate failures or verification pages.
async function retryIPv4(url, detail) {
  const args = ['-q','-4','-sS','--compressed','--connect-timeout','12','--max-time','35',
    '--proto','=http,https','--proto-redir',url.startsWith('https:') ? '=https' : '=http,https',
    '--max-redirs','5','-A',userAgent,'-w','%{response_code}'];
  if (!detail) args.push('--location');
  const {stdout} = await run('curl',[...args,'--',url],{encoding:'buffer',maxBuffer:8*1024*1024,timeout:38000});
  const code = stdout.subarray(-3).toString();
  if (!/^2[0-9]{2}$/.test(code)) throw Error('HTTP ' + code);
  return decode(stdout.subarray(0,-3),'');
}

async function fetchPage(url, detail = false) {
  const res = await fetch(url, { signal: AbortSignal.timeout(35000), redirect: detail ? 'error' : 'follow',
    headers: {'User-Agent':userAgent} });
  if (!res.ok) { await res.body?.cancel(); throw Error('HTTP ' + res.status); }
  const buf = Buffer.from(await res.arrayBuffer());
  return decode(buf,res.headers.get('content-type') || '');
}

function decode(buf,contentType) {
  const declaration = contentType + ' ' + buf.subarray(0,2048).toString('latin1');
  const charset = declaration.match(/charset\s*=\s*["']?([\w-]+)/i)?.[1] || 'utf-8';
  try { return new TextDecoder(/^gb2312$/i.test(charset) ? 'gbk' : charset).decode(buf); }
  catch { return buf.toString('utf8'); }
}

const describe = e => String(e.cause?.code || e.message || e).slice(0,140);
async function grab(url, detail) {
  for (let i=0; ; i++) {
    try { return await fetchPage(url, detail); }
    catch (e) {
      if (i || /^HTTP 4(?!08|29)/.test(describe(e))) throw e;
      await new Promise(resolve => setTimeout(resolve, 2000));
      if (/^(ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET|ECONNRESET|ENETUNREACH)$/.test(describe(e)) || e.name === 'TimeoutError') {
        try { return await retryIPv4(url,detail); }
        catch (retry) {
          if (retry.code === 'ENOENT') continue;
          const reason = retry.code === 28 ? '超时' : retry.code ? 'curl ' + retry.code : describe(retry);
          throw Error(describe(e) + ' / IPv4 ' + reason);
        }
      }
    }
  }
}

export async function check(cfg, state, mode, load = grab, date = beijingDate()) {
  const month = Number(date.slice(5,7));
  const retry = mode === 'failed';
  const jobs = select(cfg, month, retry ? 'all' : mode).filter(j => !retry || state[j.id]?.failures);
  if (retry && !jobs.length) return {checkedAt:date,month,mode,year:cfg.admissionYear,checked:0,rows:[],failed:0,changed:0,baselines:0};
  if (!jobs.length || new Set(jobs.map(j=>j.id)).size !== jobs.length) throw Error('检查清单为空或 ID 重复');
  const details = new Map();
  async function visit(job) {
    const {id,name,url,why,critical} = job;
    const row = {id,name,url,why,critical,notices:[],errors:[]};
    const prev = state[id] || {};
    let next;
    try { next = inspect(await load(url, false), job, cfg); }
    catch(e) { row.errors.push({url, error:describe(e)}); }
    if (next) {
      for (const [address,notice] of Object.entries(next.notices || {})) {
        const old = prev.notices?.[address];
        try {
          if (!details.has(address)) details.set(address, load(address,true));
          const info = inspect(await details.get(address), {url:address,keywords:['085400','电子信息']}, cfg);
          notice.fingerprint = info.hash + info.linkHash;
          notice.hits = info.hits;
        } catch(e) {
          row.errors.push({url:address,error:describe(e)});
          if (old?.fingerprint) notice.fingerprint = old.fingerprint;
        }
        if (old?.title !== notice.title || old?.fingerprint !== notice.fingerprint)
          row.notices.push({url:address,...notice});
      }
      const first = !prev.hash || (job.list && !prev.notices) || (prev.url && prev.url !== url);
      const changed = job.list
        ? row.notices.length || Object.keys(prev.notices || {}).some(k => !next.notices[k])
        : prev.hash !== next.hash || (prev.linkHash && prev.linkHash !== next.linkHash);
      row.status = first ? 'baseline' : changed ? 'changed' : 'unchanged';
      row.newHits = next.hits.filter(k => !(prev.hits || []).includes(k));
      // Retain ordinary page fingerprints across transient failures. List pages only
      // notify for matching notices, not menus and unrelated news.
      state[id] = {...next, url, seenAt: row.status === 'unchanged' ? prev.seenAt : date};
    } else {
      row.status = 'failed';
      state[id] = {...prev};
    }
    if (row.errors.length) {
      const limit = critical ? 1 : 2;
      row.streak = Math.min(limit, (prev.failures || 0) + 1);
      state[id].failures = row.streak;
      row.alert = row.streak === limit && (prev.failures || 0) < limit;
    } else if (prev.failures) row.recovered = true;
    return row;
  }
  const rows = [];
  let cursor = 0;
  async function worker() {
    while (cursor < jobs.length) {
      const i = cursor++;
      rows[i] = await visit(jobs[i]);
    }
  }
  await Promise.all(Array.from({length:4},worker));
  return {checkedAt:date,month,mode,year:cfg.admissionYear,checked:rows.length,rows,
    failed:rows.filter(r=>r.errors.length).length,changed:rows.filter(r=>r.status==='changed').length,
    baselines:rows.filter(r=>r.status==='baseline').length};
}

async function main() {
  const args = process.argv.slice(2);
  const mode = args.includes('--all') ? 'all' : args.includes('--failed') ? 'failed' : args.includes('--focus') ? 'focus' : 'season';
  const statePath = 'data/.watch-state.json';
  const state = existsSync(file(statePath)) ? read(statePath) : {};
  const report = await check(read('data/watch-targets.json'), state, mode);
  const save = (name,obj) => writeFileSync(file(name),JSON.stringify(obj,null,1)+'\n');
  save('watch-report.json',report);
  if (!args.includes('--dry-run')) save(statePath,state);
  if (args.includes('--json')) console.log(JSON.stringify(report,null,2));
  else {
    console.log(report.checkedAt, mode, '检查',report.checked,'个来源，变化',report.changed,'首次核对',report.baselines,'异常',report.failed);
    for (const r of report.rows) console.log(r.status,r.name,r.url,...r.errors.map(e=>e.error+' '+e.url));
  }
  if (report.failed && !args.includes('--ci')) process.exitCode = 2;
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
