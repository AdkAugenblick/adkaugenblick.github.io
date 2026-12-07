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

# Local-only experimental model: frozen prospective predictions, no NWS inputs.
from zoneinfo import ZoneInfo
LOCAL = ZoneInfo("America/New_York")
MODEL = "local-trend-diurnal-rain-v3"
def local_hour(t):
    d=dt.datetime.fromtimestamp(t,LOCAL)
    return d.hour+d.minute/60
def nearest(times, target, tolerance=900):
    i=bisect.bisect_left(times,target)
    near=times[max(0,i-1):i+1]
    if not near: return None
    t=min(near,key=lambda x:abs(x-target))
    return t if abs(t-target)<=tolerance else None
# Precipitation: local-only persistence prior and historical station analogs.
# The initial probability is heuristic, not a calibrated meteorological forecast.
def rain_features(rows, times, t):
    r=rows[t]
    rate=r.get("rain_rate_in_hr")
    humidity=r.get("humidity_pct")
    pressure=r.get("pressure_inhg")
    if not valid(rate) or rate<0 or not valid(humidity): return None
    old=nearest(times,t-3600,1800)
    prev=rows[old].get("pressure_inhg") if old is not None and old<t else None
    change=pressure-prev if valid(pressure) and valid(prev) else 0
    return (rate>0,humidity,change)

def wet_hour(rows,times,start):
    # Require sufficiently frequent readings throughout the verification hour.
    # Missing observations are not dry weather. Daily totals may reset at midnight.
    left=bisect.bisect_left(times,start-900)
    right=bisect.bisect_right(times,start+3600+900)
    available=[t for t in times[left:right] if start-900<=t<=start+4500
               and valid(rows[t].get("rain_rate_in_hr")) and rows[t]["rain_rate_in_hr"]>=0]
    before=[t for t in available if t<=start]
    after=[t for t in available if t>=start+3600]
    if not before or not after: return None
    covered=[t for t in available if before[-1]<=t<=after[0]]
    if any(b-a>1200 for a,b in zip(covered,covered[1:])): return None
    inside=[t for t in covered if start<=t<start+3600]
    if any(rows[t]["rain_rate_in_hr"]>0 for t in inside): return 1
    # A measured rise in the daily total entirely within the hour also counts.
    for a,b in zip(covered,covered[1:]):
        if a<start or b>start+3600: continue
        if dt.datetime.fromtimestamp(a,LOCAL).date()!=dt.datetime.fromtimestamp(b,LOCAL).date(): continue
        x,y=rows[a].get("rain_daily_in"),rows[b].get("rain_daily_in")
        if valid(x) and valid(y) and y>x+1e-6: return 1
    return 0

def rain_prediction(rows,times,last,target,analogs):
    features=rain_features(rows,times,last)
    if features is None: return None,0
    wet,humidity,change=features
    lead=max(0,(target-last)/3600)
    # Moisture and falling pressure modify a deliberately conservative prior.
    background=max(.08,min(.65,.12+.009*max(0,humidity-65)+max(-.08,min(.16,-change*2))))
    prior=background+((.85 if wet else .12)-background)*math.exp(-lead/3)
    # Compare only fully observed, already completed future hours of older analogs.
    samples=[]
    for t,f in analogs:
        delta=target-last
        hour=t+delta
        if hour+4500>last: continue
        distance=(2 if wet!=f[0] else 0)+abs(humidity-f[1])/12+abs(change-f[2])/.08
        if distance>2: continue
        outcome=wet_hour(rows,times,hour)
        if outcome is not None: samples.append((distance,t,outcome))
    # Limit correlated examples: at most one analog per six-hour block.
    chosen={}
    for d,t,y in sorted(samples):
        chosen.setdefault(int(t//21600),(d,y))
    weighted=[(math.exp(-d),y) for d,y in chosen.values()]
    total=sum(w for w,y in weighted)
    p=(8*prior+sum(w*y for w,y in weighted))/(8+total)
    return round(100*max(.02,min(.98,p))),len(weighted)

def local_predictions(obs, forecasts, now):
    folder=ROOT/"local_forecasts"
    folder.mkdir(parents=True,exist_ok=True)
    bucket=now.strftime("%Y-%m-%d-%H")
    path=folder/(bucket+"-v3.json")
    issue=now.timestamp()
    values={stamp(r["observed_at"]):r["temperature_f"] for r in obs
            if valid(r.get("temperature_f")) and issue-60*86400<=stamp(r["observed_at"])<=issue}
    times=sorted(values)
    rain_rows={stamp(r["observed_at"]):r for r in obs if issue-60*86400<=stamp(r["observed_at"])<=issue}
    rain_times=sorted(rain_rows)
    if not path.exists() and times and issue-times[-1]<=1800:
        last=times[-1]
        prior=[t for t in times if 1800<=last-t<=7200]
        trend=(values[last]-values[prior[0]])/((last-prior[0])/3600) if prior else 0
        trend=max(-4,min(4,trend))
        # Use past same-clock-hour changes, with at most one example per day.
        # Sparse training smoothly shrinks toward persistence / damped trend.
        first=(int(issue)//3600+1)*3600
        benchmark=max((f for f in forecasts if stamp(f["retrieved_at"])<=issue
                       and (not f.get("issued_at") or stamp(f["issued_at"])<=stamp(f["retrieved_at"]))),
                      key=lambda f:stamp(f["retrieved_at"]),default=None)
        nws={}
        if benchmark:
            for p in benchmark["periods"]:
                v=p.get("temperature")
                if valid(v) and p.get("unit") in ("F","C"):
                    nws[stamp(p["start"])]=v if p["unit"]=="F" else v*9/5+32
        # Hourly analogs limit runtime and avoid repeated near-identical readings.
        analogs=[]
        for t in rain_times:
            if analogs and t-analogs[-1][0]<3600: continue
            f=rain_features(rain_rows,rain_times,t)
            if f is not None: analogs.append((t,f))
        periods=[]
        for target in range(first,first+144*3600,3600):
            lead=(target-last)/3600
            daily={}
            for t in times:
                if t>=last or t+lead*3600>last: break
                dist=abs(local_hour(t)-local_hour(last))
                dist=min(dist,24-dist)
                if dist>0.75: continue
                end=nearest(times,t+lead*3600)
                if end is None or end>last or end<=t: continue
                day=dt.datetime.fromtimestamp(t,LOCAL).date().isoformat()
                if day not in daily or dist<daily[day][0]:
                    daily[day]=(dist,values[end]-values[t])
            changes=[v[1] for v in daily.values()]
            n=len(changes)
            baseline=trend*min(lead,2)*math.exp(-max(0,lead-2)/3)
            weight=n/(n+7)
            predicted=values[last]+(1-weight)*baseline+weight*(statistics.mean(changes) if n else 0)
            probability,rain_n=rain_prediction(rain_rows,rain_times,last,target,analogs)
            summary=("Precipitation likely" if probability>=60 else "Precipitation possible" if probability>=30 else "Low precipitation chance") if probability is not None else None
            periods.append({"start":dt.datetime.fromtimestamp(target,UTC).isoformat(),
                            "end":dt.datetime.fromtimestamp(target+3600,UTC).isoformat(),
                            "temperature":round(predicted,2),"unit":"F","training_days":n,
                            "nws_temperature_f":nws.get(target),
                            "precipitation_pct":probability,"precipitation_training_analogs":rain_n,"summary":summary})
        snapshot={"source":"Wetterfrosch","model":MODEL,"retrieved_at":now.isoformat(),
                  "observed_at":dt.datetime.fromtimestamp(last,UTC).isoformat(),
                  "training_observations":len(times),
                  "nws_retrieved_at":benchmark["retrieved_at"] if benchmark else None,
                  "periods":periods}
        path.write_text(json.dumps(snapshot,indent=2,allow_nan=False)+"\n",encoding="utf-8")
    snapshots=sorted((read(p) for p in folder.glob("*.json")),key=lambda f:stamp(f["retrieved_at"]))
    if snapshots:
        (ROOT/"local_forecast.json").write_text(json.dumps(snapshots[-1],indent=2,allow_nan=False)+"\n",encoding="utf-8")
    return snapshots

def paired_comparison(obs, snapshots, now):
    bytime={stamp(r["observed_at"]):r for r in obs if valid(r.get("temperature_f"))}
    times=sorted(t for t in bytime if t<=now)
    candidates={}
    for f in snapshots:
        issue=stamp(f["retrieved_at"])
        if issue>now: continue
        for p in f["periods"]:
            target=stamp(p["start"])
            if target+900>now or not valid(p.get("nws_temperature_f")) or not valid(p.get("temperature")): continue
            lead=(target-issue)/3600
            for h in HORIZONS:
                key=(target,h)
                if h<=lead<h+2 and (key not in candidates or issue>candidates[key][0]):
                    candidates[key]=(issue,p)
    groups={g:{h:{"local":[],"nws":[]} for h in HORIZONS} for g in ("commissioning","formal")}
    for (target,h),(issue,p) in sorted(candidates.items()):
        t=nearest(times,target)
        if t is None or t<=issue: continue
        r=bytime[t]
        g="commissioning" if r.get("quality")=="commissioning" else "formal"
        for name,v in (("local",p["temperature"]),("nws",p["nws_temperature_f"])):
            actual=r["temperature_f"]
            groups[g][h][name].append({"target":p["start"],"observed_at":r["observed_at"],
                "forecast_retrieved_at":dt.datetime.fromtimestamp(issue,UTC).isoformat(),
                "lead_hours":round((target-issue)/3600,2),"forecast_f":round(v,2),
                "actual_f":round(actual,2),"error_f":round(v-actual,2)})
    return {g:{str(h):{name:summarize(rows) for name,rows in models.items()}
               for h,models in horizons.items()} for g,horizons in groups.items()}

def main():
    now=dt.datetime.now(UTC)
    obs=[r for p in sorted((ROOT/"observations").glob("*.json")) for r in read(p)]
    forecasts=[read(p) for p in sorted((ROOT/"forecasts").glob("*.json"))]
    pairs=score(obs,forecasts,now.timestamp())
    report={"updated_at":now.isoformat(),"observation_count":len(obs),"forecast_snapshot_count":len(forecasts),"source":"National Weather Service","groups":{g:{str(h):summarize(rows) for h,rows in horizons.items()} for g,horizons in pairs.items()}}
    snapshots=local_predictions(obs,forecasts,now)
    report["local_snapshot_count"]=len(snapshots)
    report["comparison"]=paired_comparison(obs,snapshots,now.timestamp())
    ROOT.mkdir(parents=True,exist_ok=True)
    (ROOT/"accuracy.json").write_text(json.dumps(report,indent=2,allow_nan=False)+"\n",encoding="utf-8")
if __name__=="__main__": main()
