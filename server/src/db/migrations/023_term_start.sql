-- WEB-29: the sheikh's term start, for the report card's «منذ بداية الفصل» period.
alter table users add column if not exists term_start date;
