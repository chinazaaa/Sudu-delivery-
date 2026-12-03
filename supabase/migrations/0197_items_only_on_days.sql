-- An item that can only be ordered for certain days of the week, such as a
-- Thursday deal. Weekdays as JavaScript counts them, 0 for Sunday, in a
-- comma list: '4' is Thursdays. Empty means any day, which is every item
-- there already is.
alter table menu_items add column if not exists only_days text not null default '';
update menu_items set only_days = '4', available = true
 where name = 'Super thursday'
   and restaurant_id = (select id from restaurants where name ilike 'Krispy%' limit 1);
