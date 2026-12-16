import assert from "node:assert/strict";
import { classAt, applyTiming, indexTimers, lessonTime } from "./lesson.mjs";
const data = {classes:["123","456"],students:[]};
for(const [c,window] of [["123","08:10–09:10"],["456","09:10–10:10"]]){
  data.students.push({class:c,scores:{EP01:{attempts:["01","08"].map(day=>({
    submitted_at_local:"2026/12/"+day+" "+window.slice(0,5)+":11", class_window:window
  }))}}});
}
const local = s=>Date.parse("2026-12-15T"+s+"+08:00");
assert.equal(classAt(data,local("09:09:59")),"123");
assert.equal(classAt(data,local("09:10:00")),"456");
assert.equal(classAt(data,local("10:10:00")),null);
assert.equal(classAt(data,local("09:20:00")+86400000),null);
const timer={group:"456",ep:"EP02",start:lessonTime(local("09:20:00"))};
const map=indexTimers([timer,timer]);
assert.throws(()=>indexTimers([timer,{...timer,start:"2026/12/15 09:21:00"}]));
for(const [time,expected] of [["09:19:59",undefined],["09:20:00",10],["09:26:59",70],["09:27:00",80],["09:27:59",80],["09:28:00",undefined]]){
 const a={submitted_at_local:"2026/12/15 "+time,score:90};
 applyTiming(a,"123","EP02",map);
 applyTiming(a,"456","EP01",map);
 assert.equal(a.published_score,undefined);
 applyTiming(a,"456","EP02",map);
 applyTiming(a,"456","EP02",map);
 assert.equal(a.published_score,expected);
 assert.equal(a.score,90);
}
for (const [extra,expected] of [[{eligible:false},undefined],[{published_score:95},95],[{score:10},0]]){
 const a={submitted_at_local:"2026/12/15 09:20:20",score:90,...extra};
 applyTiming(a,"456","EP02",map);
 assert.equal(a.published_score,expected);
}
