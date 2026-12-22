# Compose

Docker Compose profiles for the local stack: `core`, `observability`, `automation`, and `analytics`. Each one starts without the others.

## Profile `core`
| Service | From your PC | From another container | Data |
| --- | --- | --- | --- |
| PostgreSQL 16 | `localhost:5432` | `postgres:5432` | `postgres-data` volume |
| Supabase Auth (GoTrue), through `supabase-gateway` | <http://localhost:54321/auth/v1> | `http://supabase-gateway:54321/auth/v1` | `auth` schema in PostgreSQL |
| Mailpit (local inbox) | <http://localhost:8025> | `mailpit:1025` (SMTP) | In memory |
| Redis | `localhost:6379` | `redis:6379` | `redis-data` volume |
| Redpanda, Kafka API | `localhost:19092` | `redpanda:9092` | `redpanda-data` volume |
| Redpanda, Admin API | `localhost:19644` | `redpanda:9644` | Same volume |

Ports listen on `127.0.0.1` only. Users and passwords are in your `.env`.

### Supabase Auth
The same server as production, configured like [`supabase_auth.tf`](../terraform/supabase_auth.tf) ([ADR 0125](../../docs/adr/0125-supabase-auth-local-respaldo-y-retiro-de-keycloak.md)): sign-up by invitation only, confirmed e-mail, passwords of 12 or more characters with lower and upper case, digits and symbols, TOTP, 10-minute **ES256** tokens and the access token hook of the core (`custom_access_token_hook`, V32), which puts `tenant_id` in the token and refuses an account without a business. Every e-mail (invitations, password resets) lands in Mailpit at <http://localhost:8025>.

- The one-shot service `supabase-auth-db` runs [`supabase-auth/setup-database.sql`](supabase-auth/setup-database.sql) on each start: the `auth` schema and the `supabase_auth_admin` login that a Supabase project already has. The core's tests run the same file.
- `bash scripts/create-dev-env.sh` generates the private ES256 key, the HS256 secret that only verifies the `service_role` key, and that key (`SUPABASE_SERVICE_ROLE_KEY`). They stay in `.env`.
- `supabase-gateway` (nginx) stands in for the API gateway of a Supabase project: Auth answers under `/auth/v1` on port 54321, so the issuer is `http://localhost:54321/auth/v1`, shaped like `https://<ref>.supabase.co/auth/v1`. The core trusts it by default and the panel uses `PANEL_SUPABASE_URL=http://localhost:54321`. GoTrue itself publishes no port.
- The gateway also serves the e-mail templates of production ([`supabase-gateway/templates`](supabase-gateway/templates), the same text as `supabase_auth.tf`), so an invitation links to the panel's `/auth/confirm` like in the cloud. Change both places together.
- Sign-in fails with 500 until the core has started once, because the hook function comes from its migrations.

Local sign-in, step by step:

1. Start the profile and then the core once, so Flyway creates the hook: `bash scripts/wait-for-profile.sh core`, then `./mvnw spring-boot:run` in `services/core`.
2. Create a person: `bash scripts/create-local-login.sh manager@pos.localhost manager`. It asks for the password without echo, creates a business named "Negocio local" (or uses the tenant id you pass third) and links the account.
3. Get a token and call the core:

   ```bash
   token=$(curl -s -X POST 'http://localhost:54321/auth/v1/token?grant_type=password' -H 'Content-Type: application/json' \
     -d '{"email":"manager@pos.localhost","password":"<the password>"}' | sed -E 's/.*"access_token":"([^"]+)".*/\1/')
   curl -s -H "Authorization: Bearer $token" http://localhost:8080/me
   ```

An owner also needs a TOTP factor (`aal2`) before the core answers; the panel enrolls it on the first sign-in ([panel](../../apps/web/README.md)). `bash scripts/check-local-auth.sh` checks the server the way CI does.

## Profile `observability`
Applications send everything to the collector, which routes traces to Tempo, metrics to Prometheus, and logs to Loki. Grafana reads all three.

| Service | From your PC | From another container | Data |
| --- | --- | --- | --- |
| OpenTelemetry Collector, OTLP/HTTP | `localhost:4318` | `otel-collector:4318` | None |
| OpenTelemetry Collector, OTLP/gRPC | `localhost:4317` | `otel-collector:4317` | None |
| Prometheus | <http://localhost:9090> | `http://prometheus:9090` | `prometheus-data` volume, 7 days |
| Loki | Not published | `http://loki:3100` | `loki-data` volume, 7 days |
| Tempo | Not published | `http://tempo:3200` | `tempo-data` volume, 7 days |
| Grafana | <http://localhost:3001> | `http://grafana:3000` | None. Its [data sources and dashboards](../grafana/README.md) come from Git |

Two things that look wrong and are not:

- `health-tools` shows `Exited (0)` in `docker compose ps --all`. The Loki and collector images have no shell or HTTP client, so this service copies a static BusyBox to a shared volume for their health checks and then exits.
- Tempo logs `no jobs found` every 15 seconds while it has nothing to compact.

## Profile `automation`
| Service | From your PC | From another container | Data |
| --- | --- | --- | --- |
| n8n | <http://localhost:5678> | `http://n8n:5678` | `n8n-data` volume, with SQLite |

The first visit asks you to create the owner account, which only exists on that volume. `N8N_ENCRYPTION_KEY` encrypts the credentials stored there. If you change the key, n8n cannot read them, so delete the volume too.

Compose uses the version that n8n tags as `stable`. Its prereleases have normal-looking Docker tags, so before you merge a Dependabot update, check that `stable` already points to that version.

n8n lists some deprecated settings when it starts. None of them affects local use today.

## Profile `analytics`
| Service | From your PC | From another container | Data |
| --- | --- | --- | --- |
| Analytics API | <http://localhost:8000/health> | `http://analytics-api:8000` | None |
| dbt with DuckDB | A command, not a server | Not applicable | `analytics-data` volume |

dbt does not start with the profile, because it runs and then exits. A failed run leaves its data on the volume until the next `dbt build` with correct data. The [analytics service](../../services/analytics/README.md) lists its commands.

## Commands
Run them from the repository root, after `bash scripts/create-dev-env.sh`.

Run that script again after pulling changes. It adds new variables to `.env` and keeps the values it already has. Until then, every `docker compose` command fails and names the missing variable, even for another profile, because Compose reads the whole file.

Start a profile and check that every service is healthy within two minutes:

```bash
bash scripts/wait-for-profile.sh core
```

```bash
bash scripts/wait-for-profile.sh observability
```

```bash
bash scripts/wait-for-profile.sh automation
```

```bash
bash scripts/wait-for-profile.sh analytics
```

The script also builds the images of the profile. It prints `No services to build` for a profile that only uses published images.

Fill the [Grafana dashboard](http://localhost:3001/d/pos-overview) with about two minutes of simulated sales:

```bash
bash scripts/send-test-telemetry.sh
```

Check the whole route. This sends a trace, metrics, and a log, and fails unless Grafana can read them:

```bash
bash scripts/check-observability.sh
```

Stop a profile and keep its data. If another profile is still running, `Resource is still in use` only means that it still needs the network:

```bash
docker compose --profile core down
```

```bash
docker compose --profile observability down
```

```bash
docker compose --profile automation down
```

```bash
docker compose --profile analytics down
```

Stop everything and delete all local data. `--volumes` only deletes the volumes of the profiles you name:

```bash
docker compose --profile core --profile observability --profile automation --profile analytics down --volumes
```

After pulling AUTH-06, run `bash scripts/create-dev-env.sh` once: it adds the four `SUPABASE_*` variables and keeps your values, and `supabase-auth-db` prepares the existing volume. If you replace `.env`, delete the volumes too, because they still expect the old passwords.

Keycloak left in AUTH-08 (ADR 0125). The `KEYCLOAK_*` lines of an old `.env` are no longer read and can go, and so can the `keycloak` database of an old volume (`docker compose exec postgres psql -U pos_admin -d pos_saas -c 'DROP DATABASE keycloak'`, then `DROP ROLE keycloak`); leaving them does no harm. `docker image rm quay.io/keycloak/keycloak:26.8.1` frees about 750 MB.

## Measured resources
Measured with `docker stats --no-stream`, on Windows 11 with Docker Desktop and WSL2, which gives Docker 7.6 GiB of RAM. These numbers will grow under real use, and they do not include the WSL2 virtual machine itself.

### Profile `core`
Measured on 2026-11-02, idle, shortly after a first start with empty data. Keycloak (642 MiB) left in AUTH-08; Supabase Auth, Mailpit and the gateway were measured idle on 2026-12-21:

| Service | Memory |
| --- | --- |
| Redpanda | 194 MiB |
| PostgreSQL | 63 MiB |
| Mailpit | 16 MiB |
| Supabase Auth | 15 MiB |
| Supabase gateway | 12 MiB |
| Redis | 8 MiB |
| **Total** | **308 MiB** |

The first start with empty data took 49 seconds, and a restart with existing data took 27. Neither includes the image download.

### Profile `observability`
Measured on 2026-11-03, shortly after two minutes of simulated sales, with the dashboard and some traces opened in Grafana:

| Service | Memory |
| --- | --- |
| Grafana | 796 MiB |
| Tempo | 378 MiB |
| Loki | 89 MiB |
| Prometheus | 33 MiB |
| OpenTelemetry Collector | 27 MiB |
| **Total** | **1,323 MiB** |

Grafana and Tempo vary the most: a shorter session on a throwaway stack gave 343 MiB and 89 MiB. With `core` running too, the local stack uses about 2.2 GiB of the 7.6 GiB that Docker sees. The first start took 35 seconds, and a restart with existing data took 34. Neither includes the image download.

### Profiles `automation` and `analytics`
Measured on 2026-11-03 on a throwaway stack. Both profiles were idle, and n8n had no workflows:

| Service | Memory |
| --- | --- |
| n8n | 383 MiB |
| Analytics API | 43 MiB |
| **Total** | **426 MiB** |

n8n varies the most: it used 897 MiB shortly after a first start with empty data. dbt only uses memory while it runs.

| Profile | First start | Restart with existing data |
| --- | --- | --- |
| `automation` | 27 seconds | 11 to 17 seconds |
| `analytics` | 6 seconds | 7 seconds |

Neither column includes downloading or building the images. The n8n download is about 300 MiB, and the two analytics images take about 760 MB of disk.
