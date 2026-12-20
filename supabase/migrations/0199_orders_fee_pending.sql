-- An order whose delivery fee has not been put on yet (a hamper: it depends on
-- where it is going). While it is true the customer is not asked to pay.
alter table orders add column if not exists fee_pending boolean not null default false;
