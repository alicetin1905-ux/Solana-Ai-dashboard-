# Deployment

## On your own machine

```bash
npm ci
npm run build
npm start
```

Needs Node.js 22.12 or newer. The dashboard is at <http://127.0.0.1:8787>. Data is stored in `./data`.

## For long runs: PostgreSQL

```bash
docker compose up -d
DATABASE_URL=postgres://lab:lab@127.0.0.1:5432/lab npm start
```

Migrations run at start. The password in `docker-compose.yml` is for local use only. Change it before exposing the database.

The first start creates a new account. Data is not moved between the embedded and the external database.

## On a server

1. Set `HOST=0.0.0.0` and a long random `API_TOKEN`. The server refuses to start without the token.
2. Put a reverse proxy with TLS in front, and allow WebSocket upgrades on `/api/ws`.
3. Run it under a service manager that sends SIGTERM to stop, such as systemd.

Example service:

```ini
[Service]
WorkingDirectory=/opt/memecoin-lab
EnvironmentFile=/opt/memecoin-lab/lab.env
ExecStart=/usr/bin/node --import tsx server/src/main.ts
Restart=on-failure
User=lab
```

Run **one** server per database. A second one refuses to start.

## Operations

| Task | How |
|---|---|
| Health check | `GET /api/health` |
| Counters | `GET /api/metrics` |
| Backup | `pg_dump`, or stop the server and copy `./data` |
| Update | Stop, `git pull`, `npm ci`, `npm run build`, start |
| Behind an HTTP proxy | Set `NODE_USE_ENV_PROXY=1` as well as the proxy variables |

A free Jupiter key and a dedicated RPC URL are the two most useful upgrades. See `.env.example`.
