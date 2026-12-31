# Agent boardroom

[![tests](https://github.com/asafyace/agent-boardroom/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/asafyace/agent-boardroom/actions/workflows/test.yml) [![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE) ![node 22.18+](https://img.shields.io/badge/node-22.18%2B-339933)

I had built a board of agents before. When a model call failed, that one quietly fell back to a canned answer, and nobody could tell.

Five AI agents debate a decision and vote, and OpenTelemetry shows who broke, what it cost and whether the answer changed.

A board with a missing member still answers with full confidence, and the answer can be a different one.

[Watch the two and a half minute video](https://youtu.be/GbJWRVhDKT4) or read on.

<a href="https://youtu.be/GbJWRVhDKT4"><img src="docs/video.png" alt="Video: one AI broke, the vote changed. Five robots at a table, the middle one is broken." width="560"></a>

<table>
<tr><th>Everybody is present: B wins</th></tr>
<tr><td><picture><source media="(prefers-color-scheme: dark)" srcset="docs/healthy_board_dark.svg"><img src="docs/healthy_board_light.svg" alt="Maya, Lena, Iris and Theo back option B, Omar backs option C. Option B is chosen."></picture></td></tr>
<tr><th>Same question, same seed, and the model behind Iris is down: C wins</th></tr>
<tr><td><picture><source media="(prefers-color-scheme: dark)" srcset="docs/degraded_board_dark.svg"><img src="docs/degraded_board_light.svg" alt="Iris has left the board. Maya backs A, Theo backs B, Omar and Lena back C. Option C is chosen."></picture></td></tr>
</table>

A screen that shows only the answer would look healthy both times. The trace doesn't:

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/degraded_trace_dark.svg"><img src="docs/degraded_trace_light.svg" alt="Trace of the second debate. Iris has two failed attempts marked 503 during the openings and never appears again."></picture>

## ✨ Technologies

- `TypeScript`
- `Node.js`
- `OpenTelemetry`
- `Jaeger`
- `Prometheus`
- `Grafana`
- `Docker Compose`
- `GitHub Actions`

## 🚀 Features

- Start a debate, break one agent and run it again
- Write your own question and members
- One trace per debate, with alerts and a Grafana dashboard
- Runs on a simulated model, or with an Anthropic or OpenAI key

**A missing agent changes decisions, and it matters which one.** `npm run absences` repeats the same debate with 200 different seeds and takes one member away each time:

| Who is missing | What the board chooses | Decision changed |
|---|---|---|
| Nobody | B 200 | |
| Maya | B 200 | 0 of 200 |
| Omar | B 200 | 0 of 200 |
| Iris | B 103, C 97 | 97 of 200 |
| Theo | B 70, C 69, A 61 | 130 of 200 |
| Lena | A 197, B 3 | 197 of 200 |

These are simulated agents that follow rules, so the numbers say nothing about a real model. They show why "one of five failed" is not enough to know. You need to see who.

**A retry that worked still costs money.** A reply that isn't valid JSON is thrown away and paid for. It shows as a failed attempt inside a turn that succeeded.

**You don't need to keep every trace.** The collector does what the board recommends in the demo: it keeps every debate where something failed or somebody was missing, and a share of the rest. With that share at 10 percent and 60 debates, it kept 13: all 5 that lost a member, all 5 with a failed attempt, and 3 of the 50 healthy ones. The metrics still counted 60, because they are counted before sampling.

```bash
KEEP_HEALTHY_PERCENT=10 docker compose up -d
```

## 📍 The Process

This is a new version that starts from that mistake. Claude wrote the code, the tests and most of this text with me.

## 🚦 Running the Project

You need Node 22.18 or newer. No account, no key, no cost.

```bash
git clone https://github.com/asafyace/agent-boardroom && cd agent-boardroom
npm ci
npm start
```

Open http://localhost:8080, start a debate, then pick a way to break one of the agents and start it again. You can also write your own question and members.

For the full setup with an OpenTelemetry Collector, Jaeger, Prometheus alerts and a Grafana dashboard:

```bash
docker compose up --build -d
npm run load      # 20 debates, some of them with a broken agent
npm run verify    # asks Jaeger, Prometheus and Grafana what they saw
```

Grafana is on http://localhost:3000 and Jaeger is on http://localhost:16686.

## How it works

```mermaid
flowchart LR
  page[Web page] -- question --> engine[Debate engine]
  engine -- events and spans, live --> page
  engine --> model[Simulated model, Anthropic or OpenAI API]
  engine -- OTLP --> collector[OpenTelemetry Collector]
  collector -- sampled traces --> jaeger[Jaeger]
  collector -- metrics --> prometheus[Prometheus and alerts]
  jaeger --> grafana[Grafana]
  prometheus --> grafana
```

One debate is one trace. Under it are four phases: openings, cross examination, vote and verdict. Each phase holds the turns of the agents, and each turn holds its model calls, up to two. Members score every option, the chair sets up to two pairs that disagree most against each other, and then everybody votes. Votes are weighted by confidence.

| Look here | For this |
|---|---|
| [src/engine/debate.ts](src/engine/debate.ts) | The debate, and what happens when a member drops out |
| [src/engine/agent.ts](src/engine/agent.ts) | One turn: attempts, time limit, spans, metrics and cost |
| [deploy/collector.yaml](deploy/collector.yaml) | Which traces are kept |
| [deploy/alerts.yml](deploy/alerts.yml) | When somebody should be told |

## Decisions

- **A failed agent leaves the board, and the result says so.** Replacing its answer with a default would hide the problem. The debate stops if half of the members or more are gone.
- **The count decides and the chair only explains.** No model can change the result by writing a persuasive summary.
- **Prompts and replies are never recorded in the telemetry.** They may hold private data. The trace keeps sizes, times, costs and reasons.
- **No price, no cost.** With a real model you give the price yourself, because a guessed one goes out of date without telling anybody.
- **OpenTelemetry names and OTLP only.** Spans and metrics use the conventions for generative AI, so another backend needs two environment variables and no code. Those conventions are still marked as in development and may change.
- **No framework.** The orchestration is one file of about 240 lines, and reading it is the point.

## Use a real model

Copy `.env.example`, fill in a provider, a key and a model, and start with `node --env-file=.env src/server.ts`. A debate with five members makes about 20 calls. The key stays on the server.

## Tests

```bash
npm test             # 44 tests, about two seconds
npm run typecheck
npm run verify       # 11 checks against the running Docker stack
```

They cover the vote, the quorum, time limits, refused replies, the shape of the trace, the cost of failed calls, the HTTP limits and that no prompt text leaks into a span. Both run on GitHub for every push.

What is not tested: the Anthropic and OpenAI clients have only talked to a local stand in, never to the real services. The drawings and the dashboard queries are tested, but no test opens the page or the dashboard in a browser.

## Limits

- It is a demo for one machine. There is no login, so don't put it on the open internet with a real key.
- Agents only talk. They have no tools and no memory between debates.
- Grafana opens without a login, on your machine only.
- The members are made up. Resemblance to your last meeting is accidental.

[MIT license](LICENSE)
