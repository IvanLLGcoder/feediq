# Getting help

**Something is broken** → open a [bug report](../../issues/new?template=bug.yml).
Please include the output of `curl -s http://127.0.0.1:8490/health` and the last
lines of the bridge log; the template asks for exactly what is needed.

**A question about how to use or set up FeedIQ** → open a
[question](../../issues/new?template=question.yml). Setup questions are welcome;
they usually mean the documentation was unclear, which is a bug in its own right.

**An idea** → open a [feature request](../../issues/new?template=feature.yml).

**A security issue** → do *not* open an issue. Follow [SECURITY.md](SECURITY.md).

## Before you file

Two checks resolve most reports:

1. **Is the bridge running?** `curl -s http://127.0.0.1:8490/health` should
   answer with JSON. If it does not, FeedIQ has nothing to talk to — see
   [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md).
2. **Is the client paired?** The same call with your token —
   `curl -s -H "X-FeedIQ-Token: <token>" http://127.0.0.1:8490/health` — should
   report `"paired": true`. An unpaired client gets a 401 on every other route.

## What is out of scope

FeedIQ grades what YouTube shows you; it does not change what YouTube
recommends, does not run without a local bridge, and does not ship a hosted
service. Requests to add a cloud backend, an account system or telemetry will be
declined — see the product principle in [docs/SPEC.md](docs/SPEC.md).
