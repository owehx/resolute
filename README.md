# Resolute

**An AI advisory council for the President of the United States.**
COSC 490 Senior Project · Project 2 — *AI agents advising the US President (≥10 top-level agents)* · Morgan State University

Thirteen advisor agents — each one a real cabinet-level portfolio — sit around a 3D table, read the live federal data
for their portfolio, take a position on the decision in front of the President, answer each other in a debate round,
and hand the floor to a Chief of Staff agent who writes the decision memo.

## What it does

| Screen | What you get |
|---|---|
| **Situation Room** | 12 live indicators (national debt ticking in real time, unemployment, CPI, 10-year yield, geomagnetic storms, weather alerts, tropical cyclones, wildfires, FEMA declarations, exploited vulnerabilities, earthquakes); a U.S. map with four layers (weather alerts, FEMA, wildfires, earthquakes) and a briefing for any state you click; a world map of where today's headlines point, with live storm positions; the yield curve; cyber; hazards; eight news desks; executive orders; Congress. Every panel has an "ask the council" hook. |
| **Council Chamber** | A live 3D room: the President at the head of an oval table, the Chief of Staff at the foot, thirteen advisors around it. Put a decision to the council and watch it run — advisors light up and nod as they speak, their stance and confidence appear over their heads, and debate arcs are drawn between colleagues who answer each other. The decision memo streams in beside the room. |
| **Private line** | Click any advisor (in the room, on a position card, or on the roster) to talk to them one-on-one. Each answers from its own live briefing. |
| **President's Daily Brief** | The Chief of Staff reads every feed and writes the day's brief, with the President at the Resolute desk above it. |
| **Advisors** | The roster: each agent's mandate, how it argues, and exactly which live feeds it reads. |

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

## The reasoning engine

No API keys live in this project. The backend drives the AI CLIs already signed in on the machine:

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

## Stack

- **Backend** — Python 3.12, FastAPI, asyncio fan-out with bounded parallelism, httpx, Pydantic v2, SSE streaming.
- **Frontend** — React 19 + TypeScript + Vite, Tailwind v4, three.js via react-three-fiber/drei for the chamber and
  the Oval Office, d3-geo + TopoJSON for the maps, react-markdown for the memos.

```
backend/app/
  main.py            API + serves the built UI
  agents/roster.py   the 13 advisors + Chief of Staff: mandates, lenses, feeds, prompts
  agents/council.py  route → deliberate → debate → decide; private chat; daily brief
  agents/briefing.py turns live feeds into per-portfolio briefings
  data/sources.py    every live feed
  llm/               claude_local · codex_local · gemini · auto fallback
frontend/src/
  views/             SituationRoom · Council · DailyBrief · Advisors
  components/        Chamber (3D) · PresidentMascot (3D) · USMap · WorldWatch · AdvisorChat
```
