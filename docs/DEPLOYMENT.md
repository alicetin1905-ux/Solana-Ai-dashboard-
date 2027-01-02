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

## On your phone, through Tailscale

The dashboard stays on this machine and is passed on only to devices in your own Tailscale network. Never use Tailscale Funnel for it: that is public.

1. Put the full name of the machine in `.env`: `ALLOWED_HOSTS=my-mac.example.ts.net`. Only this exact name is accepted; without `API_TOKEN`, every other name is refused.
2. Restart the lab.
3. Run `tailscale serve --bg --https=8443 http://127.0.0.1:8787` and open `https://my-mac.example.ts.net:8443`.

On an iPhone, open that address in Safari and choose Share, Add to Home Screen. It then opens full screen with its own icon.

Every device in that network can then use the whole dashboard, settings included. Set `API_TOKEN` as well when you share the network with others. Undo it with `tailscale serve --https=8443 off`.

## Messages on your phone

The lab can send a message when it buys, sells, stops working, runs again, or has had to pause buying for ten minutes, and after every 30 closed trades with the result so far. It uses [ntfy](https://ntfy.sh), a free app that needs no account.

1. Run `npm run notify -- setup`. It adds a secret channel name to `.env`.
2. Restart the lab: `npm run service -- restart`.
3. Install the ntfy app. On the System page of the dashboard, choose “Show channel name” and subscribe to that name in the app.
4. Choose “Send a test”.

Only the coin's symbol, the amount, the result and the number of trades won and lost are sent, never addresses, balances or keys. Messages pass through the ntfy server, which keeps them for some hours, and anyone who knows the channel name can read them. To change it, remove the `NTFY_TOPIC` line and repeat the steps. `NTFY_URL` can point to your own ntfy server.

Messages about a stopped lab come from the service that restarts it. When the whole computer is off or has no internet, nothing can be sent; messages from the last six hours follow once the connection is back, unless the lab was restarted meanwhile.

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
| Backup | Automatic for the embedded database, see below. PostgreSQL server: `pg_dump` |
| Update | Stop, `git pull`, `npm ci`, `npm run build`, start |
| Behind an HTTP proxy | Set `NODE_USE_ENV_PROXY=1` as well as the proxy variables |

A free Jupiter key and a dedicated RPC URL are the two most useful upgrades. See `.env.example`.

## Backups

With the embedded database the lab copies itself once a day to `data/backups` and keeps the last seven. Each copy is opened and counted before it counts as a backup. The System page shows the last one; a failure appears as an alert. Other work waits only while the files are copied, which is nearly instant on a Mac. It needs free disk space of three times the database plus 1 GB for a moment.

```bash
npm run backup -- list
npm run backup -- check lab-2026-12-30T0215.tar.gz
```

To go back, stop the lab first, restore, and start it again. The database that was there is moved aside, not deleted.

```bash
npm run service -- off
npm run backup -- restore lab-2026-12-30T0215.tar.gz
npm run service -- on
```

These copies are on the same disk, so they do not help when that disk fails. Set `BACKUP_DIR` in `.env` to a folder on another disk to keep them there instead.
