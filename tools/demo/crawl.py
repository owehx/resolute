"""Record every GET the frontend makes from a running backend (127.0.0.1:8490) into frontend/public/demo/."""
import json, os, re, sys, urllib.request, urllib.parse
from concurrent.futures import ThreadPoolExecutor
B = "http://127.0.0.1:8490"
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../frontend/public/demo")
os.makedirs(OUT + "/api", exist_ok=True); os.makedirs(OUT + "/texture", exist_ok=True)
saved = {}
def key(u): return re.sub(r"[^A-Za-z0-9._-]", "_", u[len("/api/"):])
def get(u, save=True):
    try:
        with urllib.request.urlopen(B + u, timeout=120) as r:
            data = r.read()
    except Exception as e:
        print("FAIL", u, e); return None
    if save:
        open(f"{OUT}/api/{key(u)}.json", "wb").write(data); saved[u] = len(data)
    return json.loads(data)
def many(urls):
    with ThreadPoolExecutor(8) as ex: return list(ex.map(get, urls))

base = ["/api/health", "/api/advisors", "/api/situation", "/api/sessions", "/api/orders", "/api/orders/examples",
        "/api/redphone/setup", "/api/wargame/scenarios", "/api/city/presets", "/api/brief/today",
        "/api/space/textures", "/api/markets", "/api/markets/midterms", "/api/markets/2028", "/api/opinion",
        "/api/opinion/history", "/api/world", "/api/world/iss"]
res = dict(zip(base, many(base)))
adv = [a["id"] for a in res["/api/advisors"]["advisors"]]
many([f"/api/offices/{a}" for a in adv] + [f"/api/offices/{a}/documents" for a in adv] + [f"/api/markets/office/{a}" for a in adv])
states = ["AL","AK","AZ","AR","CA","CO","CT","DE","DC","FL","GA","HI","ID","IL","IN","IA","KS","KY","LA","ME","MD","MA","MI","MN","MS","MO","MT","NE","NV","NH","NJ","NM","NY","NC","ND","OH","OK","OR","PA","RI","SC","SD","TN","TX","UT","VT","VA","WA","WV","WI","WY","PR"]
many([f"/api/state/{s}" for s in states])
many([f"/api/sessions/{s['id']}" for s in res["/api/sessions"]["sessions"]])
# markets history for every token we can find
toks = set()
def walk(o):
    if isinstance(o, dict):
        for k, v in o.items():
            if k == "token" and isinstance(v, str) and v: toks.add(v)
            else: walk(v)
    elif isinstance(o, list):
        for v in o: walk(v)
import glob
for f in glob.glob(OUT + "/api/markets*.json"): walk(json.load(open(f)))
print("tokens", len(toks))
many([f"/api/markets/history?token={t}&interval={i}" for t in toks for i in ("1w", "1m", "3m", "max")])
# city
for p in res["/api/city/presets"]["presets"]:
    m = get(f"/api/city/model?preset={p['id']}")
    if m and m.get("center"):
        lat, lon = m["center"]
        print("city", p["id"], lat, lon)
        many([f"/api/city/live?lat={lat}&lon={lon}", f"/api/city/air?lat={lat}&lon={lon}"])
for n in ("base", "night", "day"):
    with urllib.request.urlopen(f"{B}/api/space/texture/{n}", timeout=120) as r: open(f"{OUT}/texture/{n}.jpg", "wb").write(r.read())
print(len(saved), "files", sum(saved.values()) // 1024, "KB")
