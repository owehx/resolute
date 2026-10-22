import shutil, subprocess, sys, time
from gradio_client import Client

STYLE = ("Photograph, official government portrait, head and shoulders, centered, eye level, "
         "{who}. Calm, serious, composed expression. Background softly blurred: {bg}. "
         "Canon EOS R5, 85mm f/1.8, soft key light, natural skin texture, photorealistic, editorial")
CAST = {
 "president": ("a fictional President of the United States, distinguished man in his early 60s, silver hair neatly combed, navy suit, white shirt, solid red tie, American flag lapel pin", "the Oval Office with gold drapes, windows and the American flag"),
 "nsa": ("a fictional National Security Advisor, woman in her late 40s, dark hair pulled back, charcoal suit, pearl earrings", "a dim wood-paneled situation room with screens"),
 "state": ("a fictional Secretary of State, Black woman in her mid 50s, short natural grey-streaked hair, navy suit, silk scarf", "an ornate diplomatic reception room with flags"),
 "defense": ("a fictional Secretary of Defense, man in his late 50s, former general, close-cropped grey hair, strong jaw, dark suit, blue tie, flag lapel pin", "a formal office with the American flag and a military flag"),
 "treasury": ("a fictional Secretary of the Treasury, man in his early 60s, bald, wire-rimmed glasses, dark grey suit, light blue tie", "a classical building interior with marble columns"),
 "nec": ("a fictional economic adviser, South Asian woman in her early 40s, shoulder-length black hair, navy blazer, white blouse", "a modern government office with tall windows"),
 "dhs": ("a fictional Secretary of Homeland Security, Latina woman in her early 50s, dark hair, black suit, flag lapel pin", "an emergency operations center with large screens"),
 "dni": ("a fictional Director of National Intelligence, man in his late 40s, short dark hair, neatly trimmed beard, dark suit, dark tie", "a dim secure briefing room with blue light"),
 "counsel": ("a fictional White House Counsel, woman in her mid 50s, blonde bob haircut, black suit, white blouse", "a law library with leather-bound books"),
 "energy": ("a fictional Secretary of Energy, Black man in his mid 50s, glasses, short grey beard, grey suit, dark green tie", "a power grid control room with screens"),
 "hhs": ("a fictional Secretary of Health and Human Services, physician, woman in her early 60s, short silver hair, navy suit", "a bright modern hospital corridor"),
 "ostp": ("a fictional White House science and technology director, East Asian man in his mid 40s, glasses, navy blazer, light blue open-collar shirt", "a research laboratory with blue light"),
 "omb": ("a fictional budget director, woman in her late 40s, auburn hair, tortoiseshell glasses, grey suit", "an office with neat stacks of budget documents"),
 "comms": ("a fictional White House Communications Director, man in his mid 30s, short dark curly hair, slim navy suit, white shirt, no tie", "a press briefing room with a blue backdrop"),
}
WIDE = {
 "room-cabinet": "Photograph of an empty formal government cabinet room, long oval mahogany conference table with leather chairs, cream walls with classical moldings, American flags, brass chandelier, soft daylight from tall windows, wide angle, photorealistic architectural photography, no people",
 "room-oval": "Photograph of an empty presidential oval office, large carved wooden desk in front of tall windows with gold drapes, American flag and presidential flag on poles, gold carpet, soft afternoon light, photorealistic architectural interior photography, no people",
}
only = set(sys.argv[1:])
c = Client("black-forest-labs/FLUX.1-schnell", verbose=False)

def make(name, prompt, w, h, seed):
    for attempt in range(3):
        try:
            r = c.predict(prompt=prompt, seed=seed, randomize_seed=False, width=w, height=h, num_inference_steps=4, api_name="/infer")
            path = r[0] if isinstance(r, (list, tuple)) else r
            out = f"/Users/teddy/Documents/COSC/frontend/public/portraits/{name}.jpg"
            subprocess.run(["sips", "-s", "format", "jpeg", "-s", "formatOptions", "88", path, "--out", out], capture_output=True)
            print("ok", name, flush=True)
            return
        except Exception as e:
            print("retry", name, repr(e)[:200], flush=True)
            time.sleep(8)
    print("FAILED", name, flush=True)

for i, (k, (who, bg)) in enumerate(CAST.items()):
    if not only or k in only:
        make(k, STYLE.format(who=who, bg=bg), 1024, 1024, 100 + i)
for k, p in WIDE.items():
    if not only or k in only:
        make(k, p, 1536, 864, 7)
