-- WEB-31: «عدد الأثمان المحفوظة» on the report card is what the student memorised
-- in the period (sheikh, 2026-12-20): his position at the end minus his position
-- at the start. Halaqa kept only the current position, so record every change.
create table if not exists student_position_history (
  id bigserial primary key,
  student_id uuid not null references students(id) on delete cascade,
  thumun_id int,
  surah text,
  source text not null default 'change' check (source in ('seed', 'change')),
  recorded_at timestamptz not null default now()
);
create index if not exists idx_position_history_student on student_position_history (student_id, recorded_at);

create or replace function record_student_position() returns trigger language plpgsql as $$
begin
  if new.memorization_thumun_id is null and coalesce(new.memorization_surah, '') = '' then
    return new;
  end if;
  if tg_op = 'INSERT'
     or new.memorization_thumun_id is distinct from old.memorization_thumun_id
     or new.memorization_surah is distinct from old.memorization_surah then
    insert into student_position_history (student_id, thumun_id, surah)
    values (new.id, new.memorization_thumun_id, nullif(new.memorization_surah, ''));
  end if;
  return new;
end $$;

drop trigger if exists trg_student_position on students;
create trigger trg_student_position
  after insert or update of memorization_thumun_id, memorization_surah on students
  for each row execute function record_student_position();

-- Starting point: everyone's position as it stood at the end of Sunday 20 Dec
-- (Tripoli), the last exam day before this was built. Only once.
insert into student_position_history (student_id, thumun_id, surah, source, recorded_at)
select s.id, s.memorization_thumun_id, nullif(s.memorization_surah, ''), 'seed',
       timestamptz '2026-12-20 23:59:59 Africa/Tripoli'
from students s
where (s.memorization_thumun_id is not null or coalesce(s.memorization_surah, '') <> '')
  and not exists (select 1 from student_position_history h where h.student_id = s.id and h.source = 'seed');
