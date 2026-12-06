-- Admin roles: owner manages the admin team, admin runs the shop.
-- Admins created before this migration were added by hand through SQL, so they become owners.
alter table public.admin_users
  add column role text not null default 'admin' check (role in ('owner', 'admin')),
  add column invited_by uuid references auth.users(id) on delete set null;

update public.admin_users set role = 'owner';

create index admin_users_role_idx on public.admin_users (role);
