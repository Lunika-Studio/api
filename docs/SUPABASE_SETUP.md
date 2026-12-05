# Supabase setup

## Confirmed project

Lulika Store exists under Lulika, Free plan, Singapore. Its dashboard was Healthy when inspected on 5 December 2026.

Project reference: `gdrlmajikahbmtsxgrnu`.

## Credentials

- API repository `.env`: project URL, backend secret key, PostgreSQL session pooler DATABASE_URL with SSL.
- Admin repository `.env.local`: project URL and publishable API key only; API URL defaults to localhost:4000.
- Store repository `.env.local`: API_URL only. Store never needs a database password or privileged Supabase key.

The database password and admin account password must be entered by the user. Do not paste secrets into tracked docs, chat, screenshots, or command output. New privileged keys or permission grants require explicit approval when using browser controls.

## Schema and buckets

The initial migration in this repository's supabase/migrations creates ten business tables, indexes, server-only table grants, RLS, and two buckets:

| Bucket | Public | Limit | Types |
| --- | --- | --- | --- |
| products | Yes | 20 MiB/file | JPEG, PNG, WebP, GLB |
| payment-proofs | No | 3 MiB/file | JPEG, PNG, WebP |

Do not add public upload/list policies to these buckets. API-authorized upload workflows are implemented in later milestones. The initial migration does not create any customer, order, product, or admin data.

## First admin

Disable public self-signup before launch; provision the first admin through the Supabase dashboard. Add the created Auth user UUID to `public.admin_users` through an owner-controlled SQL operation. A valid Supabase session alone grants no admin rights. The API verifies the user with Supabase and separately checks this membership table.

Example SQL with an explicit placeholder (replace before running):

```sql
insert into public.admin_users (user_id)
values ('REPLACE_WITH_AUTH_USER_UUID');
```

## Before launch

- Verify unauthenticated and authenticated non-admin accounts cannot read orders, proofs, or admin membership.
- Test authorized uploads and reject forged file content, oversized files, invalid tokens, and order mismatches.
- Test concurrent checkout, idempotency, cancelled reservations, expired order cleanup, and payment status transitions.
- Restrict Auth redirect URLs and API CORS to deployed app origins.
- Set production environment variables, TLS, shared rate limiting for multiple API replicas, database backups, and retention for customer data and receipts.
- Configure real bank and WhatsApp information; checkout stays disabled until configured.
- Re-evaluate Free-plan pause and storage limits before serving paying customers.
