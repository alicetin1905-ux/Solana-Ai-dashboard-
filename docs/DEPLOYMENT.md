# Deployment

## On your own machine

```bash
npm ci
npm run build
npm start
```

Needs Node.js 22.12 or newer. The dashboard is at <http://127.0.0.1:8787>. Data is stored in `./data`.

## Restart by itself (macOS)

```bash
npm run service -- on        # start now and at every login
npm run service -- status
npm run service -- restart   # after an update of the server
npm run service -- off       # stop and remove
```

This installs a launch agent, `~/Library/LaunchAgents/local.memecoinlab.plist`. No Terminal window is needed. It

- starts the lab again after a crash, 5 seconds later and at most 60 seconds apart when it keeps failing;
- replaces a lab that does not answer `/api/health` for about a minute (back within about a minute and a half);
- keeps the Mac from idle sleep while it runs;
- leaves a lab alone that you started yourself with `npm start`, and takes over when that one stops.

It runs after you log in, not at the login screen, and cannot run while the Mac is off or asleep. Open positions are not watched during that time. The log is `data/service.log`; the previous 10 MB are kept in `service.log.1`.

On other systems, let your service manager run `node --import tsx server/src/keepAlive.ts`.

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
