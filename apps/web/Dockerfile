# syntax=docker/dockerfile:1
# Image of the owner panel and the self-invoicing portal (/factura) for Cloud Run (ADR 0130). Tests do not run
# here: the TypeScript check of CI already ran them on the same commit before it reached main.
# Build from the repository root, since the lockfile of the pnpm workspace lives there:
#   docker build --file apps/web/Dockerfile --tag pos-web .
#
# Only the standalone output of Next.js reaches the final image (the server plus the node_modules it really
# imports), so the compressed image stays near 60 MB inside the 0.5 GB free tier of Artifact Registry.

FROM node:24.24.0-alpine3.25@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS build
WORKDIR /workspace
# pnpm comes from the packageManager field of package.json, so the image and CI use the same version.
RUN corepack enable

# The manifests first, so a code change reuses the installed dependencies. pnpm reads every project of the
# workspace to check the lockfile, but installs only the panel and what it depends on.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY apps/pos/package.json apps/pos/
COPY packages/contracts/package.json packages/contracts/
COPY packages/money/package.json packages/money/
COPY packages/promotions/package.json packages/promotions/
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter "@pos-saas/web..."

# The panel imports the promotion evaluator and the money logic as TypeScript sources (ADR 0145).
COPY packages/money packages/money
COPY packages/promotions packages/promotions
COPY apps/web apps/web
ENV NEXT_TELEMETRY_DISABLED=1 \
    NEXT_OUTPUT_STANDALONE=1
RUN pnpm --filter @pos-saas/web build

FROM node:24.24.0-alpine3.25@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=8080

# The standalone server keeps the workspace layout, so server.js sits under apps/web. Static files and public/
# are not part of it and are copied next to it.
COPY --from=build --chown=node:node /workspace/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /workspace/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=node:node /workspace/apps/web/public ./apps/web/public

# The unprivileged user of the Node image; the server never runs as root.
USER node
EXPOSE 8080
CMD ["node", "apps/web/server.js"]
