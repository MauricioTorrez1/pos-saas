# infra/terraform-aws

The AWS target of [ADR 0168](../../docs/adr/0168-plan-de-escalamiento-a-aws.md): where production moves once the
triggers of that ADR are met. Until then nothing here exists in any account; production stays in
[`infra/terraform`](../terraform) (Cloud Run, Supabase, R2).

| | |
| --- | --- |
| Compute | ECS Fargate: core and panel behind one ALB (host rules), private analytics API in Cloud Map |
| Database | RDS PostgreSQL 17, private subnets, TLS forced, master password managed by RDS; RLS unchanged |
| Storage | S3 for the encrypted backups (same retention by prefix as R2) and the repair photos |
| Jobs | Flyway, the daily dump and the weekly retraining as Fargate tasks; EventBridge Scheduler |
| Identity | Supabase Auth stays; GitHub Actions deploys through OIDC (no access keys) |
| Observability | CloudWatch Logs, alarms to e-mail, AWS Budgets |

Modules: `network`, `edge`, `database`, `storage`, `ecs_task`, `ecs_service`.

## Checks (CI, no credentials)

```bash
terraform fmt -check -recursive
terraform init -backend=false -lockfile=readonly
terraform validate
tflint --init && tflint --recursive --config="$PWD/.tflint.hcl"
```

The *Terraform AWS* job of `.github/workflows/infra.yml` runs exactly this. `plan` and `apply` need the owner's
AWS session and are never run from CI or a Claude session: see [`docs/migrar-a-aws.md`](../../docs/migrar-a-aws.md).

## State

Local by default (ignored by Git). For the real migration, copy `backend.tf.example` to `backend.tf`: S3 with
native locking (`use_lockfile`, Terraform 1.10+). The state holds no password: RDS keeps the master one in Secrets
Manager and every other secret is filled with the AWS CLI.

## Rehearsal

`infra/backup/test-aws-rehearsal.sh` moves a migrated, seeded "Supabase" into an "RDS" stand-in with the real
backup format, as a master user without `SUPERUSER` or `BYPASSRLS`, and checks rows, policies, Flyway and RLS. It
runs every day in the *AWS cutover rehearsal* job of `.github/workflows/backup.yml`.
