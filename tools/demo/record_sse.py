"""Record one SSE stream: record_sse.py <path> <json body> <out.json>. Copy results to frontend/public/demo/sse/ and rebuild index.json."""
import json, sys, time, urllib.request
path, body, out = sys.argv[1], sys.argv[2], sys.argv[3]
req = urllib.request.Request("http://127.0.0.1:8490" + path, data=body.encode(), headers={"Content-Type": "application/json"}, method="POST")
t0 = time.time(); events = []
with urllib.request.urlopen(req, timeout=1200) as r:
    buf = b""
    while True:
        chunk = r.read1(65536) if hasattr(r, "read1") else r.read(1)
        if not chunk: break
        buf += chunk
        while b"\n\n" in buf:
            ev, buf = buf.split(b"\n\n", 1)
            for line in ev.decode().split("\n"):
                if line.startswith("data: "):
                    events.append([round(time.time() - t0, 3), json.loads(line[6:])])
json.dump({"path": path, "body": json.loads(body), "seconds": round(time.time() - t0, 1), "events": events}, open(out, "w"))
print(out, len(events), "events", round(time.time() - t0, 1), "s")
