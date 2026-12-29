# Dashboard

![Overview](images/overview.png)

| Page | What it answers |
|---|---|
| Overview | What is every part of the lab doing right now, and what is moving between them? See [Overview board](#overview-board) |
| Live radar | Which tokens are tracked? Search, filter by category, sort by any column, choose columns |
| Token (click a row) | Price chart, every security check, sale simulator for 0.1 to 5 SOL and the full position, strategy conditions, creator, wallet links, decisions |
| Trading arena | Where is each position in its lifecycle? Why was the last trade approved or refused? |
| Runners | How far is each runner from its exit? |
| AI agents | What did each agent actually do? Lines light up only for stored messages |
| Security | Verdicts, common failures, rug signals |
| Smart money | Wallet records and a paper test of following them |
| Analytics | Equity, balance, drawdown, results by strategy, lifecycle and day |
| Trade history | Every trade with its reasoning, quotes, timeline and ledger. CSV export |
| Research | Tournament, backtests, replay, missed opportunities, learning, reports |
| System | Source health, rate limits, background tasks, event log |
| Settings | Every parameter with its purpose, default and range, and a change log |

## Start-up sequence

Opening the app plays a short sequence of about six seconds: the logo powers on, the systems warm up, and the dashboard opens. **The checks are real.** A line turns green only when the server reports that part as working. A problem is shown in amber, and after 12 seconds the dashboard opens anyway.

It plays once per browser tab. Press **Skip** or Escape to leave it. Under Settings, Display, you can replay it or switch it off. With reduced motion it is brief and still.

The Solana logo is a trademark of its owner. This project is independent and not affiliated with Solana.

## Reading it

- **A dash means the value was not observed.** It never means zero.
- The dot at the top left shows the connection. It turns amber when data stops.
- Values flash green or red when they change.
- Colours: green is profit, red is loss or danger, cyan is live, amber is a warning, violet is AI. Signs, icons or words always repeat the meaning.
- Every analytics chart can be switched to a table.
- **Stop entries** is the kill switch. Open positions are still managed.

Layout, columns, density and motion preferences are kept in your browser. The dashboard also follows the system's reduced-motion setting.

## Overview board

Twelve tiles show the whole lab on one screen, joined by the path data takes: sources, radar, candidates, security, risk, positions, portfolio, results. Click a tile to open its page. **Layout** hides or reorders tiles; the choice is saved in the browser. Tiles show as many rows as fit; phones show the headline numbers only.

A pulse on a line means data really moved between those two tiles. Nothing pulses on a timer. If the board is quiet, the lab is quiet.

| Pulse | Comes from |
|---|---|
| Sources to radar | The server's count of processed price updates went up |
| Radar to candidates | The server's count of scored tokens went up |
| Sources to security | RugCheck answered |
| Between checks | An agent sent a message to another agent. Messages without a recipient go to the agent log |
| Positions to portfolio | A position got a new exit value, or a sale brought SOL back |
| Positions to results | A trade closed |
| Any tile to alerts | A new warning or critical event |

Blue is data, green is approved or money in, amber is refused or a warning, red is failed or lost, violet is AI commentary. The text beside the page title says what the last pulse carried. Counters arrive every two seconds, so one pulse can stand for several updates. A burst on one line is shown as a few pulses; the agent log and the AI agents page list every message. Events that happened before the page was opened do not pulse. With reduced motion the line lights up without the moving spark. The rules are in `web/src/flows.ts` and tested in `server/test/flows.test.ts`.
