# KV Service

> **⚠️ Warning:** this service is intended for internal development only. **It must not be used in a production deployment.**

An HTTP key/value service. It stores a string (`payload`) under a key and returns it on request. Each key can be protected by a token and can have an expiry (`ttl`).

Stack: Node.js + Express, PostgreSQL.

The full API documentation is the page [public/index.html](public/index.html), served by the service itself at `/`. An Italian version is available at [public/index_it.html](public/index_it.html); the EN/IT buttons at the top switch between them. The page also shows database statistics.

## Features

- **Store a value:** `POST /api/kv/{key}`, with a JSON or `multipart/form-data` body. With multipart, the payload can come from an attached file.
- **Read a value:**
  - `GET /api/kv/{key}` returns the payload and `updatedAt`;
  - `GET /api/kv/{key}/payload` returns the raw content;
  - `GET /api/kv/{key}/updatedAt` returns only the last-update date.
- **Delete a value:** `DELETE /api/kv/{key}`.
- **Statistics:** `GET /api/stats` returns the number of keys and how many were updated in the last minute and in the last hour.
- **Keys:** may contain only lowercase letters, digits and `-`.
- **Token:** optional, at least 20 alphanumeric characters. It is stored in the database as a salted SHA-256 hash.
- **Limits:** maximum number of keys, maximum body size and per-IP rate limit.
- **Automatic cleanup:** every day at 03:00, expired keys and keys not written for more than a month are deleted.

## API

The `{key}` may contain only lowercase letters, digits and `-` (e.g. `my-key-1`). This rule applies to every operation (`POST`, `GET`, `DELETE`): an invalid key returns `400`.

For protected keys, pass the token with the `x-token` header or with the `?token=` query parameter.

### Store a value (JSON)

```http
POST /api/kv/{key}
Content-Type: application/json

{ "payload": "text", "token": "Secret1234567890abcde", "ttl": 3600, "contentType": "application/json" }
```

| Field         | Description                                                                                                  |
|---------------|--------------------------------------------------------------------------------------------------------------|
| `payload`     | Required. String to store.                                                                                   |
| `token`       | Optional. If omitted, the key is public. If present, at least 20 alphanumeric characters (`A-Z`, `a-z`, `0-9`). |
| `ttl`         | Optional. Lifetime in seconds, max 2592000 (30 days).                                                         |
| `contentType` | Optional. Content-Type returned by `/payload` (default `text/plain`).                                         |

If the key already exists and is protected, the current token is required. Every `POST` overwrites all fields: an omitted field is cleared.

### Store a value from a form or file (multipart)

```http
POST /api/kv/{key}
Content-Type: multipart/form-data
```

Same fields and same rules as the JSON version. In addition, instead of `payload` you can attach a file in the `file` field: its content becomes the payload.

- Send either `payload` or `file`, not both.
- The file must be UTF-8 text (binary files are rejected with `400`) and only one file is allowed.
- `ttl` must be an integer (e.g. `3600`).
- The file and each field can be at most **50 KB**; anything larger is rejected with `413`.

### Read a value

```text
GET /api/kv/{key}            → { "payload": "text", "updatedAt": "2026-12-05T10:30:00.000Z" }
GET /api/kv/{key}/payload    → text (with the stored contentType)
GET /api/kv/{key}/updatedAt  → 2026-12-05T10:30:00.000Z (text/plain)
```

`updatedAt` is the date (ISO 8601, UTC) of the last `POST` that stored the value. In `/payload` the same date is in the `Last-Modified` header.

### Statistics

```text
GET /api/stats  → { "keys": 120, "keysUpdatedLastMinute": 3, "keysUpdatedLastHour": 45 }
```

Active (not expired) keys, and how many of them were updated in the last minute and in the last hour. Several `POST`s on the same key count as a single updated key.

### Delete a value

```text
DELETE /api/kv/{key}         → 204
```

Protected keys require the token.

### Examples

```sh
curl -X POST -H 'Content-Type: application/json' \
  -d '{"payload":"hello","token":"abcdefghij0123456789","ttl":86400}' http://host/api/kv/test

curl -F 'file=@data.json' -F 'contentType=application/json' \
  -F 'token=abcdefghij0123456789' http://host/api/kv/test

curl -H 'x-token: abcdefghij0123456789' http://host/api/kv/test/payload

curl -X DELETE -H 'x-token: abcdefghij0123456789' http://host/api/kv/test
```

### Errors

| Status | Meaning                                                                      |
|--------|------------------------------------------------------------------------------|
| `400`  | Invalid parameters (e.g. key with disallowed characters or token too short) |
| `403`  | Wrong token                                                                  |
| `404`  | Key not found or expired                                                     |
| `413`  | Body too large                                                               |
| `429`  | Too many requests                                                            |
| `500`  | Internal error (e.g. database unreachable)                                   |
| `507`  | Key limit reached                                                            |

All errors have a JSON body of the form `{ "error": "message" }`.

### Limits

- At most **1000 keys** (`MAX_KEYS`). Once the limit is reached no new keys can be created, but existing keys can still be updated.
- `POST` body at most **50 KB** (`MAX_BODY`); anything larger is rejected with `413`.
- At most **60 requests per minute** per IP on the API (`RATE_LIMIT`); beyond that the response is `429`.

### Automatic deletion

A key with a `ttl` can no longer be read after it expires. In addition, every day at 03:00 (UTC) expired keys and keys not written for more than **1 month** are deleted. Every `POST` on the key resets the count; reads (`GET`) do not.


## Build and run with Docker (recommended)

Requirements: Docker with Docker Compose.

```sh
docker compose up --build
```

This starts Postgres and the application at http://localhost:3000.

Code and page are copied into the image at build time, so after every change you need to run the command again with `--build`.

### Example `docker-compose.yml`

A complete setup with the application and Postgres. The data is kept in a named volume, and the application starts only after the database is ready.

```yaml
services:
  db:
    image: postgres:17-alpine
    environment:
      POSTGRES_USER: kv
      POSTGRES_PASSWORD: kv
      POSTGRES_DB: kv
    volumes:
      - kv-data:/var/lib/postgresql/data   # data survives container restarts
    healthcheck:
      test: ["CMD", "pg_isready", "-U", "kv", "-d", "kv"]
      interval: 5s
      timeout: 3s
      retries: 10

  app:
    build: .                               # builds the image from this repository's Dockerfile
    ports: ["3000:3000"]
    environment:
      DATABASE_URL: postgres://kv:kv@db:5432/kv
      MAX_KEYS: 1000                       # optional: these are the defaults, change as needed
      MAX_BODY: 50kb
      RATE_LIMIT: 60
      TRUST_PROXY: 0
    depends_on:
      db:
        condition: service_healthy         # wait until Postgres accepts connections
    restart: on-failure

volumes:
  kv-data:
```

Start it with `docker compose up --build -d`, follow the logs with `docker compose logs -f app`, and stop it with `docker compose down`. Add `-v` to `down` to also delete the data volume.

### CI: image on Docker Hub

The GitHub Actions workflow [.github/workflows/docker.yml](.github/workflows/docker.yml) builds and pushes the image to Docker Hub as `<DOCKERHUB_USERNAME>/kttv` for `linux/amd64` and `linux/arm64` (multi-architecture image; `arm64` is built with QEMU emulation).

The workflow runs **only** when a version tag (`v1.2.3`) is pushed; pushes to `main` and pull requests do not trigger a build.

- Git tag `v1.2.3`: tags `1.2.3`, `1.2`, `latest` and `sha-<commit>`.
- Pre-release tag (e.g. `v1.2.3-rc1`): tags `1.2.3-rc1` and `sha-<commit>` only (no `latest`, no `1.2`).

To publish a release:

```sh
git tag v1.2.3
git push origin v1.2.3
```

It needs two repository secrets: `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN` (a Docker Hub access token with Read & Write permission).

## Run locally (development)

Requirements: Node.js 22 or later and a reachable PostgreSQL instance.

```sh
npm install
DATABASE_URL=postgres://user:password@localhost:5432/kv npm start
```

The database schema is created or updated automatically at startup.

## Tests

The tests use Node's test runner (`node:test`) and `supertest`. They run against a real Postgres, started with Docker on port 5433.

```sh
npm install
npm run test:db:up     # start the test Postgres (data in RAM)
npm test
npm run test:db:down   # stop and remove the test Postgres
```

Coverage:
- key and token format;
- field validation;
- JSON and multipart reads and writes;
- protected keys and token hashing, including the legacy format;
- expiry;
- key limit, body size and rate limit;
- statistics and automatic cleanup;
- error handling (database unreachable → `500`).

The tests **empty the `kv` table**. For safety they use only `TEST_DATABASE_URL` (default `postgres://kv:kv@localhost:5433/kv_test`) and never `DATABASE_URL`.

## Configuration

| Variable       | Default | Description                                            |
|----------------|---------|--------------------------------------------------------|
| `DATABASE_URL` | -       | Postgres connection (required)                         |
| `PORT`         | 3000    | HTTP port                                              |
| `MAX_KEYS`     | 1000    | Maximum number of keys                                 |
| `MAX_BODY`     | 50kb    | Maximum body size (and of each multipart part)         |
| `RATE_LIMIT`   | 60      | API requests per minute per IP                         |
| `TRUST_PROXY`  | 0       | Number of reverse proxies in front of the service      |
| `BASE_PATH`    | (empty) | Prefix added in front of all routes (e.g. `/kv`)       |

With `BASE_PATH=/kv` every route moves under the prefix: the API becomes `/kv/api/kv/{key}`, `/kv/api/stats` and so on, and the documentation page is served at `/kv/`. A leading `/` is added and a trailing `/` removed if needed.

`docker-compose.yml` sets these values explicitly, and those values take precedence over the defaults in the table.
