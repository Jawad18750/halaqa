-- WEB-31: recover the memorisation levels from before the history was kept
-- (20 Dec 2026). Every result, weekly attendance and report-card message has
-- the student's level at that moment in its text:
--   «مستوى الحفظ الحالي: سورة النساء — ثمن 65 (…)»  or  «…: سورة عبس»
-- One row per change of level, only from before the student's first history row.
-- The first is a 'seed' (he was already there), the rest are 'change'.
with levels as (
  select l.id, l.student_id, l.created_at,
         substring(coalesce(l.message_body, l.message_preview) from 'مستوى الحفظ الحالي: سورة ([^\n]*)') as txt
  from notification_log l
  where l.student_id is not null
    and l.notification_type in ('session_result', 'weekly_attendance', 'report_card')
), parsed as (
  select id, student_id, created_at,
         substring(txt from 'ثمن ([0-9]{1,3})')::int as thumun_id,
         trim(regexp_replace(txt, '\s*(—|،).*$', '')) as surah
  from levels where txt is not null
), before_history as (
  select p.* from parsed p
  where p.created_at < coalesce(
    (select min(h.recorded_at) from student_position_history h where h.student_id = p.student_id),
    now())
    and (p.thumun_id between 1 and 480 or (p.thumun_id is null and p.surah <> ''))
), steps as (
  select *,
         lag(coalesce(thumun_id::text, surah)) over w as prev,
         row_number() over w as n
  from before_history
  window w as (partition by student_id order by created_at, id)
)
insert into student_position_history (student_id, thumun_id, surah, source, recorded_at)
select student_id, thumun_id, case when thumun_id is null then surah end,
       case when n = 1 then 'seed' else 'change' end, created_at
from steps
where prev is distinct from coalesce(thumun_id::text, surah);
