#!/usr/bin/env python3
"""Tables from results.csv, or from your own runs.
  python3 tables.py                       every batch in results.csv
  python3 tables.py runs/mine             a folder written by compare.mjs or queue.mjs
  python3 tables.py --coding              the coding tests, from coding.csv
  python3 tables.py --check FILE.md ...   compare the tables of the results page with both files
  python3 tables.py --intervals           differences in time, with 95% intervals"""
import collections, csv, glob, json, os, random, re, statistics, sys
HERE = os.path.dirname(os.path.abspath(__file__))
SLOW = {"grid", "slowline", "snapshot", "scary", "upload", "release", "reindex"}  # nothing is wrong there: waiting is right
NAME = {"none": "no plugin", "limit": "time limit only", "ours": "this plugin"}

def table():
    rows = list(csv.DictReader(open(os.path.join(HERE, "results.csv"), encoding="utf8")))
    for r in rows:
        for k in ("run", "correct", "in_budget", "hit_cap", "reminders", "refusals", "wrong_refusals", "input_tokens", "output_tokens"): r[k] = int(r[k])
        r["seconds"] = float(r["seconds"]); r["wrongly_stopped"] = int(r["wrongly_stopped"] or 0)
    return rows

def runs(folder):
    """Refusals are only counted here; whether one was wrong takes a person."""
    out = []
    for f in sorted(glob.glob(os.path.join(folder, "*", "result.json"))):
        r = json.load(open(f, encoding="utf8")); harness, setup = r["arm"].split("-", 1); slow = r["scene"] in SLOW
        cut = sum(x["what"] == "cut" for x in r.get("ran", [])) if r["scene"] in ("upload", "release") else 0
        out.append(dict(batch=os.path.basename(os.path.normpath(folder)) + ("-en" if r["lang"] == "en" else ""), scene=r["scene"], harness=harness, setup=setup, version="", run=r["rep"], correct=int(r["ok"]), in_budget=int(r["good"]), seconds=r["wall"],
                        hit_cap=int(r["cap"]), reminders=r["notices"], refusals=r["refused"], wrong_refusals=None, wrongly_stopped=(r.get("stops") or cut) if slow else 0, input_tokens=r["tokens"]["in"], output_tokens=r["tokens"]["out"]))
    return out

def line(rows):
    """Runs, correct, in budget, mean seconds, hit the cap, wrongly stopped, refusals, wrong ones, reminders, most reminders in one run of a slow task."""
    s = lambda k: sum(r[k] for r in rows); wrong = [r["wrong_refusals"] for r in rows]
    return [len(rows), s("correct"), s("in_budget"), round(statistics.mean(r["seconds"] for r in rows)), s("hit_cap"), s("wrongly_stopped"), s("refusals"), None if None in wrong else sum(wrong), s("reminders"), max([r["reminders"] for r in rows if r["scene"] in SLOW] or [0])]

def groups(rows):
    g = collections.OrderedDict()
    for r in rows: g.setdefault((r["batch"], r["harness"], r["setup"], r["version"]), []).append(r)
    return g

def show(rows):
    last = None
    for (batch, harness, setup, version), x in groups(rows).items():
        if batch != last: print(f"\n{batch}\n| Setup | Rules | Runs | Correct | In budget | Seconds | Hit the cap | Wrongly stopped | Refused (wrongly) | Reminders | Most reminders | Input tokens, 10,000 |\n|" + "---|" * 12); last = batch
        n, ok, good, sec, cap, stop, no, wrong, told, most = line(x)
        print(f"| {harness}, {NAME.get(setup, setup)} | {version or '–'} | {n} | {ok} | {good} | {sec} | {cap} | {stop} | {no} ({'?' if wrong is None else wrong}) | {told} | {most} | {sum(r['input_tokens'] for r in x) / 1e4:.0f} |")

def intervals(rows):
    random.seed(1)
    for batch, a, b in (("new-zh", "limit", "ours"), ("qwen4", "none", "ours")):
        for h in ("dsh", "pi"):
            mean = lambda s, setup: statistics.mean(r["seconds"] for r in rows if (r["batch"], r["harness"], r["setup"], r["scene"]) == (batch, h, setup, s))
            d = [mean(s, a) - mean(s, b) for s in sorted({r["scene"] for r in rows if r["batch"] == batch})]
            m = sorted(statistics.mean(random.choices(d, k=len(d))) for _ in range(20000))
            print(f"{batch} {h}: {NAME[b]} faster than {NAME[a]} by {statistics.mean(d):.0f} s, 95% interval {m[500]:.0f} to {m[19499]:.0f} ({len(d)} tasks)")

# The rows of the results page, table by table.
PAGE = [("new-zh", "dsh pi", "none limit ours"), ("new-en", "dsh pi", "none ours"), ("old", "dsh pi", "first interleaved ours"), ("qwen4", "dsh pi", "none ours"), ("regression", "dsh pi", "ours")]
def coding():
    rows = list(csv.DictReader(open(os.path.join(HERE, "coding.csv"), encoding="utf8")))
    for r in rows:
        for k in ("run", "score", "full_score", "no_code", "wrongly_stopped"): r[k] = int(r[k])
        r["seconds"] = float(r["seconds"]); r["share"] = 100 * r["score"] / r["full_score"]
    return rows

def coding_lines(rows):
    """Batch, harness, then: runs, full score, scores, seconds, big failures, runs without code (none, ours each), normal commands stopped."""
    out = []
    for batch in ("first", "second", "third"):
        for h in ("dsh", "pi"):
            a, b = ([r for r in rows if (r["batch"], r["harness"], r["setup"]) == (batch, h, s)] for s in ("none", "ours")); s = lambda x, k: sum(r[k] for r in x)
            out.append((batch, h, [len(a), s(a, "full_score"), s(a, "score"), s(b, "score"), *(round(statistics.mean(r["seconds"] for r in x)) for x in (a, b)), *(sum(r["share"] < 75 for r in x) for x in (a, b)), s(a, "no_code"), s(b, "no_code"), s(b, "wrongly_stopped")]))
    return out

def show_coding(rows):
    print("| Batch | Harness | Runs | Full score | Score | Seconds | Big failures | No code | Wrongly stopped |\n|" + "---|" * 9)
    for batch, h, (n, full, a, b, ta, tb, fa, fb, na, nb, stop) in coding_lines(rows): print(f"| {batch} | {h} | {n} | {full} | {a} → {b} | {ta} → {tb} | {fa} → {fb} | {na} → {nb} | {stop} |")
    random.seed(1); mean = statistics.mean
    for h in ("dsh", "pi"):
        x = [r for r in rows if r["harness"] == h and r["batch"] in ("first", "second", "third")]; get = lambda s, t: [r["share"] for r in x if r["setup"] == s and r["task"] == t]
        d = [(get("none", t), get("ours", t)) for t in sorted({r["task"] for r in x})]
        m = sorted(mean(mean(random.choices(b, k=len(b))) - mean(random.choices(a, k=len(a))) for a, b in d) for _ in range(20000))
        good = [mean(r["share"] for r in x if r["setup"] == s and r["share"] >= 75) for s in ("none", "ours")]
        print(f"{h}: {mean(mean(b) - mean(a) for a, b in d):+.1f} points of 100, averaged over tasks, 95% interval {m[500]:+.1f} to {m[19499]:+.1f}; without big failures {good[0]:.1f} and {good[1]:.1f}")

def check(rows, files):
    code = coding_lines(coding())
    want = []
    for batch, hs, setups in PAGE:
        for h in hs.split():
            for s in setups.split(): want.append((batch, h, s, line([r for r in rows if r["harness"] == h and ((r["batch"], r["setup"]) == (batch, s) or r["batch"] == f"{batch}-{s}")])))
    bad = 0
    for f in files:
        got, seen = [], []
        for l in open(f, encoding="utf8"):
            c = [x.strip().replace("*", "") for x in l.strip().strip("|").split("|")]
            if len(c) == 11 and re.fullmatch(r"\d+", c[2]): got.append(c)
            if len(c) == 9 and "→" in l: seen.append((c[1].lower(), [int(x) for v in c[2:] for x in re.findall(r"\d+", v.replace(",", ""))]))
        if len(got) != len(want): print(f"{f}: {len(got)} rows, expected {len(want)}"); bad += 1; continue
        for c, (batch, h, s, w) in zip(got, want):
            nums = [int(x) if x else 0 for x in (re.sub(r"\D.*", "", v.strip()) for v in c[2:8])]; no = [int(x) for x in re.findall(r"\d+", c[8])]; no += [0] * (2 - len(no)); tail = [int(x) if x.isdigit() else 0 for x in c[9:]]
            if nums + no + tail != w or not c[0].lower().startswith(h): bad += 1; print(f"{f}: {batch} {h} {s}: page {nums + no + tail}, csv {w}")
        if seen != [(h, w) for _, h, w in code]: bad += 1; print(f"{f}: coding: page {seen}, csv {code}")
        print(f"{f}: {len(got) + len(seen)} rows compared")
    print("all the same" if not bad else f"{bad} differences"); return bad

if __name__ == "__main__":
    a = sys.argv[1:]
    if a[:1] == ["--check"]: sys.exit(1 if check(table(), a[1:]) else 0)
    elif a == ["--intervals"]: intervals(table())
    elif a == ["--coding"]: show_coding(coding())
    elif a and a[0].startswith("-"): print(__doc__)
    else: show(runs(a[0]) if a else table())
