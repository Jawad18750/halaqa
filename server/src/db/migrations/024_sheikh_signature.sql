-- WEB-29: the sheikh's signature, photographed once and cleaned in the browser
-- (transparent PNG, ink only), printed on every report sheet.
alter table users add column if not exists signature_png text;
