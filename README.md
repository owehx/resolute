# Resolute

**An AI advisory council for the President of the United States.**

🌐 **Live demo:** https://resolute-cosc490.vercel.app (recorded replay; run it locally for live AI)

▶ **Demo film:** [`Resolute-demo.mp4`](Resolute-demo.mp4) (50 s)
COSC 490 Senior Project · Project 2 — *AI agents advising the US President (≥10 top-level agents)* · Morgan State University

Thirteen principals — each a real cabinet-level portfolio, played by a fictional official — run their own offices
with live federal data and purpose-built tools, and meet in the Cabinet Room to argue a decision out before the Chief
of Staff writes the memo.

## What it does

| Screen | What you get |
|---|---|
| **Situation Room** | 12 live indicators (national debt ticking in real time, unemployment, CPI, 10-year yield, geomagnetic storms, weather alerts, tropical cyclones, wildfires, FEMA declarations, exploited vulnerabilities, earthquakes); a U.S. map with four layers (weather alerts, FEMA, wildfires, earthquakes) and a briefing for any state you click; a world map of where today's headlines point, with live storm positions; the yield curve; cyber; hazards; eight news desks; executive orders; Congress. Every panel has an "ask the council" hook. |
| **Offices** | Every principal has an office of its own: the instruments that portfolio watches (Treasury: live debt, the deficit month by month, the yield curve; NEC: the kitchen table — groceries, gas, rent, power; DHS: the hazard map; Counsel: executive orders, courts, bills…) and a desk of signature jobs that return documents, not chat — **Prep my call** (call sheet), **Escalation options** (five-rung ladder), **Can I legally do this?** (ruling + litigation risk), **What does it cost?** (cost score + odds Congress funds it), **Kitchen-table test**, **Who needs help now?** (triage), **What do we actually know?** (intel estimate), **Prep the presser**, **Write the post**. Plus a private line to the official. |
| **Before you post** | Draft a post; Communications, Counsel, Treasury, State and the NSA review it in parallel — Go / Caution / Stop, why, the fix, and better words. |
| **Cabinet Room** | Put a decision to the Cabinet: seats light up as officials speak, stances and confidence appear under each portrait, debate arcs connect officials who answer each other, and the decision memo streams in beside the room. |
| **President's Daily Brief** | The Chief of Staff reads every feed and writes the day's brief. |

## How the council works

```
question ──► 1. ROUTE        a fast model seats the 5–8 advisors whose portfolios matter
             2. DELIBERATE   those advisors write in parallel, each over its OWN live briefing
                             → bottom line, assessment, recommendations, risk, STANCE + CONFIDENCE
             3. DEBATE       each advisor reads the others' bottom lines and answers one colleague
             4. DECIDE       the Chief of Staff writes the memo: recommendation, options table,
                             where the council splits, next 72 hours, confidence
```

Every token streams to the browser over server-sent events, so the room, the cards and the memo fill in live.

### The agents

National Security Advisor · Secretary of State · Secretary of Defense · Secretary of the Treasury · Director, National
Economic Council · Secretary of Homeland Security (DHS/FEMA) · Director of National Intelligence · White House Counsel ·
Secretary of Energy · Secretary of Health and Human Services · Director, Science and Technology Policy · Director, OMB ·
Communications Director — and the **Chief of Staff** who orchestrates them.

### Live data (all public, no keys)

| Feed | Source |
|---|---|
| Weather alerts | National Weather Service `api.weather.gov` |
| Tropical cyclones | National Hurricane Center `CurrentStorms.json` |
| Wildfires | NIFC / WFIGS current incidents (ArcGIS) |
| Disaster declarations | FEMA OpenFEMA |
| Earthquakes | USGS |
| National debt | Treasury Fiscal Data — debt to the penny |
| Yield curve | Treasury daily par yield curve |
| Jobs, inflation | Bureau of Labor Statistics |
| Exploited vulnerabilities | CISA Known Exploited Vulnerabilities catalog |
| Geomagnetic storms | NOAA Space Weather Prediction Center |
| Executive orders | Federal Register |
| Bills | Congress.gov (DEMO_KEY; set `CONGRESS_API_KEY` for more) |
| News, 8 desks | Google News RSS |

Each feed is cached with a TTL and serves its last good value if the source goes down.

## New in 0.2

| | |
|---|---|
| **Voice aide** | OpenAI Realtime (`gpt-realtime-2.1`) over WebRTC, on every page. Talk or type; it navigates, opens offices, reads live data and markets, convenes the council, records decisions, runs war games. |
| **Earth** | WebGL globe lit by the real sun: USGS quakes worldwide, NASA EONET events, hurricanes, headline hotspots with arcs from Washington, the ISS on its live orbit. |
| **Markets** | Polymarket: the 2026 midterms scored race by race against election-morning odds, the 2028 field, a watch board, and each office's own markets (fed into every advisor's briefing). |
| **War game** | A crisis played turn by turn: the World (an AI game master) moves adversaries, markets and approval; a graded after-action report at the end. |
| **Decision log** | Every council session saved (SQLite, `var/resolute.db`): reopen, follow up with context, record the President's call, draft the announcement. |

## The reasoning engine

Secrets live only in `backend/.env` (git-ignored; see `backend/.env.example`). `CLAUDE_CODE_OAUTH_TOKEN` (from
`claude setup-token`) powers the council through the Claude Code CLI; `OPENAI_API_KEY` powers the voice aide.
The backend drives:

- **Claude** through the local Claude Code CLI (`claude -p`, token streaming) — the default.
- **GPT** through the local Codex CLI on a ChatGPT plan — automatic fallback the moment Claude is out of quota.
- **Gemini** through the Gemini API — `LLM_PROVIDER=gemini GEMINI_API_KEY=…` switches the whole council.

`LLM_PROVIDER` = `auto` (default) · `claude-local` · `codex-local` · `gemini`.

## Run it

```bash
./run.sh          # builds the UI and serves everything at http://127.0.0.1:8490
./run.sh dev      # API on :8490 + hot-reloading UI on http://127.0.0.1:5173
```

Needs Python 3.12 via [uv](https://docs.astral.sh/uv/), Node 20+, and a signed-in `claude` or `codex` CLI.

### Setup, step by step

1. Clone: `git clone https://github.com/owehx/resolute.git && cd resolute`
2. Install the tools: [uv](https://docs.astral.sh/uv/getting-started/installation/) and Node 20+.
3. Give it a reasoning engine. Either sign in to the Claude Code CLI (`claude`) or the Codex CLI (`codex`), or copy
   `backend/.env.example` to `backend/.env` and set `LLM_PROVIDER=gemini` with a `GEMINI_API_KEY`.
4. Optional: `OPENAI_API_KEY` for the voice aide and `CONGRESS_API_KEY` for more Congress.gov calls.
5. Run `./run.sh`. It installs the Python and Node dependencies, builds the UI and serves it at
   http://127.0.0.1:8490.

All the live data feeds are public and need no keys.

## Stack

- **Backend** — Python 3.12, FastAPI, asyncio fan-out with bounded parallelism, httpx, Pydantic v2, SSE streaming.
- **Frontend** — React 19 + TypeScript + Vite, Tailwind v4, d3-geo + TopoJSON for the maps, react-markdown for the
  memos. Portraits of the (fictional) officials are generated with FLUX — `tools/generate_portraits.py`.

```
backend/app/
  main.py            API + serves the built UI
  agents/roster.py   the 13 advisors + Chief of Staff: mandates, lenses, feeds, prompts
  agents/council.py  route → deliberate → debate → decide; private chat; daily brief
  agents/offices.py  each office's signature tools, their document kinds, and the before-you-post review
  agents/briefing.py turns live feeds into per-portfolio briefings
  data/sources.py    every live feed
  llm/               claude_local · codex_local · gemini · auto fallback
frontend/src/
  views/             SituationRoom · Office · Council · PostCheck · DailyBrief · Advisors
  components/        CabinetRoom · Documents (one layout per document kind) · USMap · WorldWatch · AdvisorChat
```

## Team

COSC 490 Senior Project, Fall 2026, Morgan State University · Instructor: Dr. Shuangbao (Paul) Wang · Group **g8-p2**
(Project 2): Ifechukwudeni (Teddy) Oweh, Anaya Efferson, Grace Joseph, Malachi Leslie.

Poster: [`Resolute-poster.pdf`](Resolute-poster.pdf) · Presentation slides: [`Resolute-presentation.pdf`](Resolute-presentation.pdf) · System diagram: [`system-diagram.png`](system-diagram.png)

## References

[1] Anthropic. 2026. Claude Code. Retrieved from https://docs.anthropic.com/en/docs/claude-code

[2] National Weather Service. 2026. API Web Service. National Oceanic and Atmospheric Administration. Retrieved from https://www.weather.gov/documentation/services-web-api

[3] National Hurricane Center. 2026. Current Storms (CurrentStorms.json). NOAA. Retrieved from https://www.nhc.noaa.gov/

[4] National Interagency Fire Center. 2026. WFIGS Current Interagency Fire Perimeters and Incidents. Retrieved from https://data-nifc.opendata.arcgis.com/

[5] Federal Emergency Management Agency. 2026. OpenFEMA Disaster Declarations Summaries. Retrieved from https://www.fema.gov/about/openfema/api

[6] U.S. Geological Survey. 2026. Earthquake Hazards Program GeoJSON Feeds. Retrieved from https://earthquake.usgs.gov/earthquakes/feed/

[7] U.S. Department of the Treasury, Bureau of the Fiscal Service. 2026. Debt to the Penny; Monthly Treasury Statement. Fiscal Data. Retrieved from https://fiscaldata.treasury.gov/

[8] U.S. Department of the Treasury. 2026. Daily Treasury Par Yield Curve Rates. Retrieved from https://home.treasury.gov/

[9] U.S. Bureau of Labor Statistics. 2026. Public Data API (unemployment, CPI). Retrieved from https://www.bls.gov/developers/

[10] Cybersecurity and Infrastructure Security Agency. 2026. Known Exploited Vulnerabilities Catalog. Retrieved from https://www.cisa.gov/known-exploited-vulnerabilities-catalog

[11] NOAA Space Weather Prediction Center. 2026. Planetary K-index. Retrieved from https://www.swpc.noaa.gov/

[12] Office of the Federal Register. 2026. Federal Register API (executive orders). Retrieved from https://www.federalregister.gov/developers/documentation/api/v1

[13] Library of Congress. 2026. Congress.gov API. Retrieved from https://api.congress.gov/

[14] Sebastián Ramírez. 2018. FastAPI. Retrieved from https://fastapi.tiangolo.com/

[15] Meta Platforms. 2024. React 19. Retrieved from https://react.dev/

[16] Mike Bostock. 2011. D3: Data-Driven Documents (d3-geo). Retrieved from https://d3js.org/

[17] Guohao Li, Hasan Abed Al Kader Hammoud, Hani Itani, Dmitrii Khizbullin, and Bernard Ghanem. 2023. CAMEL: Communicative Agents for "Mind" Exploration of Large Language Model Society. In Advances in Neural Information Processing Systems 36 (NeurIPS 2023).

[18] Yilun Du, Shuang Li, Antonio Torralba, Joshua B. Tenenbaum, and Igor Mordatch. 2024. Improving Factuality and Reasoning in Language Models through Multiagent Debate. In Proceedings of the 41st International Conference on Machine Learning (ICML 2024).
