# Backups

Daily encrypted backups of the Supabase database to Cloudflare R2, and the scripts to restore them ([ADR 0083](../../docs/adr/0083-despliegue-automatico-y-respaldos-cifrados.md)). The owner's steps, in Spanish, are in [docs/despliegue-en-la-nube.md](../../docs/despliegue-en-la-nube.md), sections 10 to 13.

| File | Purpose |
| --- | --- |
| `Dockerfile` | Tools image: PostgreSQL 17 client tools plus `age` 1.4 from its official release, pinned by checksum (Debian's 1.2 cannot encrypt to post-quantum `age1pq1` keys). Production and the test use the same one |
| `create-backup.sh` | `pg_dump` of the `public` schema and the data of `auth.users`, `auth.identities` and `auth.mfa_factors` (format 2, a tar of both dumps, ADR 0125), checked with `pg_restore --list`, then encrypted with `age` |
| `upload-backup.sh` | Uploads to `daily/` (and `monthly/` on the 1st) and checks the stored size |
| `restore-backup.sh` | Decrypts and restores into an empty database in one transaction; the accounts go into an empty `auth` that Supabase Auth already created, or are skipped with `SKIP_AUTH_RESTORE=1`. Reads format 1 too |
| `export-users.sh` | CSV of who can sign in: e-mail, business, role, active, confirmed, dates and verified TOTP factors. Never hashes, secrets or tokens |
| `test-round-trip.sh` | Migrate (Flyway and `auth migrate` of `supabase/auth`), seed, back up, restore, compare: rows, RLS policies, Flyway history, accounts with their hashes and factors, the user export, a format 1 backup, and RLS still enforced |
| `age-recipients.txt` | Public `age` keys. The private key never enters the repository or GitHub |

Retention is handled by the R2 lifecycle rules in [`infra/terraform/r2.tf`](../terraform/r2.tf): `daily/` 30 days, `monthly/` 365 days.

## Run the restore test locally
Needs only Docker:

```bash
bash infra/backup/test-round-trip.sh
```
