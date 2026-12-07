"""Verify archived NWS hourly temperatures against outdoor station measurements."""
import bisect, datetime as dt, json, math, pathlib, statistics
ROOT = pathlib.Path("wetterfrosch/data")
HORIZONS = (1, 6, 12, 24)
UTC = dt.timezone.utc
def stamp(s):
    return dt.datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()
def valid(v):
    return type(v) in (float, int) and math.isfinite(v)
def read(p):
    return json.loads(p.read_text(encoding="utf-8"))
def score(observations, forecasts, now):
    bytime = {stamp(r["observed_at"]): r for r in observations if valid(r.get("temperature_f"))}
    times = sorted(t for t in bytime if t <= now)
    candidates = {}
    for f in forecasts:
        retrieved = stamp(f["retrieved_at"])
        if retrieved > now: continue
        issued = f.get("issued_at")
        if issued and stamp(issued) > retrieved: continue
        for p in f["periods"]:
            target = stamp(p["start"])
            v = p.get("temperature")
            if not valid(v) or p.get("unit") not in ("F","C"): continue
            if p["unit"] == "C": v = v * 9/5 + 32
            if target <= retrieved or target + 900 > now: continue
            for h in HORIZONS:
                age = (target - retrieved)/3600
                if h <= age <= h+2:
                    key = (target,h)
                    if key not in candidates or retrieved > candidates[key][0]:
                        candidates[key] = (retrieved, v)
    pairs = {"commissioning": {h: [] for h in HORIZONS}, "formal": {h: [] for h in HORIZONS}}
    for (target,h),(retrieved,v) in sorted(candidates.items()):
        i = bisect.bisect_left(times,target)
        near = times[max(0,i-1):i+1]
        if not near: continue
        t = min(near,key=lambda x:abs(x-target))
        if abs(t-target)>900 or t<=retrieved: continue
        r=bytime[t]
        group="commissioning" if r.get("quality")=="commissioning" else "formal"
        actual=r["temperature_f"]
        pairs[group][h].append({"target":dt.datetime.fromtimestamp(target,UTC).isoformat(),"observed_at":r["observed_at"],"forecast_retrieved_at":dt.datetime.fromtimestamp(retrieved,UTC).isoformat(),"lead_hours":round((target-retrieved)/3600,2),"forecast_f":round(v,2),"actual_f":round(actual,2),"error_f":round(v-actual,2)})
    return pairs
def summarize(rows):
    errors=[r["error_f"] for r in rows]
    n=len(errors)
    return {"n":n,"mae_f":round(statistics.mean(map(abs,errors)),2) if n else None,
            "bias_f":round(statistics.mean(errors),2) if n else None,
            "rmse_f":round(math.sqrt(statistics.mean(e*e for e in errors)),2) if n else None,
            "within_2f_pct":round(100*sum(abs(e)<=2 for e in errors)/n,1) if n else None,
            "recent":rows[-48:]}
def main():
    now=dt.datetime.now(UTC)
    obs=[r for p in sorted((ROOT/"observations").glob("*.json")) for r in read(p)]
    forecasts=[read(p) for p in sorted((ROOT/"forecasts").glob("*.json"))]
    pairs=score(obs,forecasts,now.timestamp())
    report={"updated_at":now.isoformat(),"observation_count":len(obs),"forecast_snapshot_count":len(forecasts),"source":"National Weather Service","groups":{g:{str(h):summarize(rows) for h,rows in horizons.items()} for g,horizons in pairs.items()}}
    ROOT.mkdir(parents=True,exist_ok=True)
    (ROOT/"accuracy.json").write_text(json.dumps(report,indent=2,allow_nan=False)+"\n",encoding="utf-8")
if __name__=="__main__": main()
