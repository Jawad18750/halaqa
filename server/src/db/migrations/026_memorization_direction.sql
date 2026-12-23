-- WEB-31: students memorise in one of two directions, and the report card's
-- count depends on it:
--   from_nas    الفاتحة, then from الناس back to البقرة (about 95% of students)
--   from_baqara from البقرة forward to الناس (Mushaf order)
alter table students add column if not exists memorization_direction text not null default 'from_nas'
  check (memorization_direction in ('from_nas', 'from_baqara'));
