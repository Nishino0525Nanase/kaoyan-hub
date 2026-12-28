// Only include public links and short titles in Issues. Never publish the raw response.
const safe = value => String(value).replace(/[\r\n<>[\]\x60\\*@|]/g,' ').slice(0,210);
const link = (title,url) => '[' + safe(title) + '](<' + url.replace(/[\s<>]/g,encodeURIComponent) + '>)';

export function render(report, runUrl) {
  const {rows, year, checkedAt, checked, failed, changed, baselines} = report;
  const summary = '检查 ' + checked + ' 个来源，完整 ' + (checked-failed) + '，异常 ' + failed
    + '，页面变化 ' + changed + '，首次核对 ' + baselines + '（变化与异常可重叠）';
  const body = ['**' + checkedAt + ' 北京时间** · ' + summary, '[运行记录](' + runUrl + ')'];
  const notices = new Map();
  for (const r of rows) for (const n of r.notices) notices.set(n.url,n);
  const focus = rows.filter(r => r.critical && r.status === 'changed' && !r.notices.length);
  const regular = rows.filter(r => !r.critical && r.status === 'changed');
  const first = rows.filter(r => r.status === 'baseline');
  const errors = rows.filter(r => r.errors.length);
  const recovered = rows.filter(r => r.recovered);
  const urgent = notices.size || focus.length;
  const alert = errors.some(r => r.alert);
  const notify = urgent || regular.length || first.length || alert || recovered.some(r=>r.critical);
  const section = (title, lines) => {
    if (lines.length) body.push('\n### ' + title, ...lines.map(l=>'- '+l));
  };
  const page = r => link(r.name,r.url);
  const describe = r => page(r) + (r.newHits?.length ? ' · 新关键词 ' + r.newHits.join('、') : '');
  section(year + ' 中大海工院 085400 相关候选公告（含校、省及全国通知）',
    [...notices.values()].map(n => link(n.title,n.url) + (n.hits?.length ? ' · 正文含 '+n.hits.join('、') : '')));
  section('重点页面变化或公告移出列表',focus.map(describe));
  if (urgent || first.length) body.push('\n请核对 767 海洋工程与技术学院、085400 电子信息、全日制统考，查看材料和截止时间。通用公告、页面变化或出现专业代码均不能证明该专业有调剂名额。');
  section('抓取或内容验证失败',errors.map(r=>page(r)+' · '+(r.critical?'重点':'普通')
    +' · '+r.errors.slice(0,3).map(e=>e.url === r.url ? safe(e.error) : link(e.error,e.url)).join('、')));
  section('首次建立基线，请核对当前公告', first.map(page));
  section('其他页面变化', regular.map(describe));
  section('恢复正常', recovered.map(page));
  const title = urgent ? '中大海工 085400｜有待核对的招生动态'
    : alert ? '数据源守望｜抓取异常' : '数据源守望｜更新与核对';
  const issue = notify ? {title:title+' · '+checkedAt,body:body.join('\n').slice(0,60000),labels:['source-changed','data']} : null;
  section('本次逐站明细', rows.map(r=> page(r)+' · '+r.status+(r.errors.length?' ⚠️':'')));
  return {issue,markdown:body.join('\n')};
}
