# Dashboard

![Overview](images/overview.png)

| Page | What it answers |
|---|---|
| Overview | What is every part of the lab doing right now, and what is moving between them? See [Overview in 3D](#overview-in-3d) and [Overview tiles](#overview-tiles) |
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

## Overview in 3D

The market agent sits in the middle, with the eleven agents around it, each with its own figure. **Tiles** at the top right switches to the flat view; the choice is saved in the browser. Click an agent for its role, state and messages.

The market agent stands for the market data all agents share. It is not a twelfth decision maker. Its colour follows the market regime: green risk-on, blue mixed, red risk-off. Every point around it is a tracked token: green is up more than 1 % in five minutes, red is down more than 1 %, blue is flat, grey has no reading. A larger point closer to the core has a higher activity score.

| Agent | Figure | One particle is |
|---|---|---|
| Discovery | Radar | A token seen at a source, new or known |
| Alpha research | Neural network | A token scored |
| Creator checks | DNA | A creator profiled |
| Smart money | Diamond with coins | A wallet read, or a buy signal updated |
| Security | Shield | A security review |
| Risk manager | Scales, swinging out on a veto | A set of risk gates evaluated |
| Entry | Crosshair | An eligible token checked for a trigger |
| Capital recovery | Coin in returning arrows | A position checked |
| Runner | Rocket | A runner checked |
| Learning | Atom | A rejected token followed up |
| Reporting | Turning pages | An equity point stored |

The figures turn all the time; that is decoration. Particles are not: the server counts what each agent processed (`work` in `/api/status`), and only an increase sends particles, first the input, then the result. The status arrives every two seconds and its particles are spread over the next two; at most 18 are drawn per line per update. Green diamonds are the data sources, coloured by health. An electric discharge is a message from one agent to another, passing through the market agent. Checks for tournament accounts count too.

With reduced motion the scene stands still and lines light up instead. On a slow computer the view lowers its resolution, then drops the glow. Without WebGL the tiles are shown.

The light of the scene is set with **3D overview brightness** under Settings, Display (default 55%).

**Open positions** shows the result if everything were sold now, after fees. The bar runs from the stop loss on the left, through what was paid (the mark), to doubled on the right. The time is the age of the sell quote behind the value; it turns amber after 45 seconds.

Click the coin's icon or name for its price chart, or anywhere else on the card for the position details.

A new sell quote is requested at the earliest after 5 seconds with one open position, 8 with two and 16 with four, because they share one request limit. In practice a few seconds are added: with two positions about 10 seconds was measured. With a free Jupiter key and `JUPITER_RPM=60` the minimum is 5 seconds up to two positions and 8 with four. Between quotes the value stands still; nothing is estimated.

## Overview tiles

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
