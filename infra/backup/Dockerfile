# Tools of the backups (ADR 0083): pg_dump, pg_restore and psql 17 (the line of Supabase) plus age.
# The daily backup and the restore test both run the scripts of this folder inside this image, so the test
# exercises exactly the tools production uses.
FROM postgres:17.12@sha256:87c8b42f423b45d5247e6aa8fdb2e7762fec164c68a50fe3eb07e7bfcaf4dbcf

# age comes from its official release, not from Debian: Debian ships 1.2, which cannot encrypt to the
# post-quantum keys (age1pq1...) that age-keygen creates since 1.3. The checksum pins the exact archive.
ARG AGE_VERSION=v1.4.0
ARG TARGETARCH
RUN set -eu; \
    case "${TARGETARCH:-amd64}" in \
      amd64) arch=amd64; sum=63d2f666efd5456eff86c956449ecb322f2b6eb6c5a5af4714ebb318650867cd ;; \
      arm64) arch=arm64; sum=2d6f8a8c3eb30f365103993601a71fce71e57eeccf6a4c43c42192f899eab436 ;; \
      *) echo "No pinned age archive for ${TARGETARCH}." >&2; exit 1 ;; \
    esac; \
    apt-get update; \
    apt-get install --yes --no-install-recommends ca-certificates curl; \
    curl --fail --silent --show-error --location --retry 5 --output /tmp/age.tar.gz \
      "https://github.com/FiloSottile/age/releases/download/${AGE_VERSION}/age-${AGE_VERSION}-linux-${arch}.tar.gz"; \
    echo "${sum}  /tmp/age.tar.gz" | sha256sum --check --strict -; \
    tar --extract --gzip --file=/tmp/age.tar.gz --directory=/usr/local/bin --strip-components=1 age/age age/age-keygen; \
    apt-get purge --yes --auto-remove curl; \
    rm -rf /var/lib/apt/lists/* /tmp/age.tar.gz; \
    age --version

COPY create-backup.sh restore-backup.sh export-users.sh /usr/local/bin/
# The image never runs a server; it only runs the scripts as an unprivileged user.
USER postgres
WORKDIR /tmp
ENTRYPOINT []
