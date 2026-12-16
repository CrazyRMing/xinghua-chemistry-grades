// 台北固定 UTC+8，時間格式與彙整檔 submitted_at_local 相同。
export function lessonTime(ms = Date.now()) {
  return new Date(ms + 28800000).toISOString().slice(0,19).replaceAll("-", "/").replace("T"," ");
}

function seconds(text) {
  return Date.parse(text.replaceAll("/", "-").replace(" ", "T") + "+08:00") / 1000;
}

// 每個授課日一票。班級與時段只取自解密後的資料，排除調課與少數日期。
export function classAt(data, ms = Date.now()) {
  const now = lessonTime(ms);
  const day = new Date(ms + 28800000).getUTCDay();
  const clock = now.slice(11,16);
  const matches = [];
  for (const group of data.classes) {
    const days = new Set(), votes = new Map();
    for (const student of data.students) {
      if (student.class !== group) continue;
      for (const entry of Object.values(student.scores)) {
        for (const a of entry?.attempts ?? []) {
          const date = a.submitted_at_local?.slice(0,10);
          if (!date || a.eligible === false || !/^\d\d:\d\d–\d\d:\d\d$/.test(a.class_window)) continue;
          days.add(date);
          if (new Date(date.replaceAll("/", "-")).getUTCDay() !== day) continue;
          const [from,to] = a.class_window.split("–");
          if (clock < from || clock >= to) continue;
          if (!votes.has(a.class_window)) votes.set(a.class_window,new Set());
          votes.get(a.class_window).add(date);
        }
      }
    }
    if ([...votes.values()].some(d=>d.size >= 2 && d.size > days.size/2)) matches.push(group);
  }
  return matches.length === 1 ? matches[0] : null;
}

export const storageKey = "xinghua-115-1-timers-v1";
export const timerKey = (group,ep,time) => [group,ep,time.slice(0,10)].join("|");

export function indexTimers(rows) {
  if (!Array.isArray(rows)) throw Error("計時檔格式錯誤");
  const map = new Map();
  for (const {group,ep,start} of rows) {
    if (typeof group !== "string" || !/^\d{3}$/.test(group) || !/^EP\d{2,}$/.test(ep) ||
        typeof start !== "string" || !Number.isFinite(seconds(start)) || lessonTime(seconds(start)*1000) !== start)
      throw Error("無效的班級、集數或時間");
    const key = timerKey(group,ep,start);
    if (map.has(key) && map.get(key).start !== start) throw Error("同班同日同集有衝突的起點");
    map.set(key,{group,ep,start});
  }
  return map;
}

export function readTimers() {
  return indexTimers(JSON.parse(localStorage.getItem(storageKey) ?? "[]"));
}

export function elapsed(start, end = lessonTime()) {
  return seconds(end) - seconds(start);
}

export function applyTiming(a, group, ep, timers) {
  if (!a.submitted_at_local || a.eligible === false || a.published_score != null || !Number.isFinite(a.score)) return;
  const timer = timers.get(timerKey(group,ep,a.submitted_at_local));
  if (!timer) return;
  const duration = elapsed(timer.start,a.submitted_at_local);
  if (!(duration >= 0 && duration < 480)) return;
  const penalty = Math.ceil((480-duration)/60)*10;
  a.published_score = Math.max(0,a.score-penalty);
  a.timer_start = timer.start;
  a.published_score_reason = "開始 " + timer.start.slice(11) + "，經過 " + Math.floor(duration/60) + " 分 " + duration%60 + " 秒，提早交卷扣 " + penalty + " 分（最低 0 分）";
}
