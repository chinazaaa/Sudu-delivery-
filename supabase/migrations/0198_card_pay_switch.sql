-- Whether card payment is offered at the checkout. On by default, so nothing
-- changes until somebody turns it off in admin.
alter table settings add column if not exists card_on text not null default 'on';
