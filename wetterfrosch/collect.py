"""Collect public outdoor weather only. Never persist or log raw responses."""
import datetime as dt
import json, math, os, pathlib, urllib.request, urllib.parse, urllib.error
from zoneinfo import ZoneInfo

ROOT = pathlib.Path("wetterfrosch/data")
ROOT.mkdir(parents=True, exist_ok=True)
NOW = dt.datetime.now(dt.timezone.utc)
def iso(ts):
    return dt.datetime.fromtimestamp(ts, dt.timezone.utc).isoformat()
def num(record, *keys):
    for key in keys:
        v = record.get(key)
        if type(v) in (int,float) and math.isfinite(v): return v
    return None
def write(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=2, allow_nan=False)+"\n", encoding="utf-8")
def load(path, default):
    return json.loads(path.read_text()) if path.exists() else default
def get(url, headers):
    with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=35) as r:
        return json.load(r)
def weatherlink(endpoint):
    return get("https://api.weatherlink.com/v2/"+endpoint+"?"+urllib.parse.urlencode({"api-key":os.environ["WEATHERLINK_API_KEY"]}), {"X-Api-Secret":os.environ["WEATHERLINK_API_SECRET"]})
def records(payload, kind):
    return [r for s in payload.get("sensors",[]) if s.get("data_structure_type")==kind for r in s.get("data",[]) if isinstance(r,dict) and num(r,"ts") is not None]
def rain_inches(record, stems, schema):
    for stem in stems:
        v = num(record, stem+"_in")
        if v is not None and v >= 0: return v
        v = num(record, stem+"_mm")
        if v is not None and v >= 0: return v / 25.4
        v = num(record, stem)
        units = str(schema.get(stem, {}).get("units", "")).lower()
        if v is not None and v >= 0:
            if "inch" in units: return v
            if "millimeter" in units or "millimetre" in units: return v / 25.4
    return None

def collect():
    station = os.environ["WEATHERLINK_STATION_ID"].strip()
    if not station.isdigit(): raise ValueError("Station ID must be numeric.")
    payload = weatherlink("current/"+station)
    outdoor = records(payload,23)
    if len(outdoor)!=1: raise ValueError("Expected exactly one console outdoor sensor record.")
    r = outdoor[0]
    ts = int(r["ts"])
    if ts > NOW.timestamp()+300 or ts < NOW.timestamp()-86400: raise ValueError("Station reading is out of date.")
    bars = records(payload,19)
    b = max(bars,key=lambda x:x["ts"]) if bars else {}
    if abs(b.get("ts",0)-ts)>1800: b={}
    daily_stems = ("rainfall_daily", "rain_day", "rainfall_day", "rain_daily", "rain_total_daily")
    rate_stems = ("rain_rate_last", "rain_rate", "rain_rate_current")
    schema = {}
    daily = rain_inches(r, daily_stems, schema)
    rate = rain_inches(r, rate_stems, schema)
    if daily is None or rate is None:
        # Report only precipitation field names, never raw records or identifiers.
        print("Available precipitation fields: "+", ".join(sorted(k for k in r if "rain" in k.lower() and k.replace("_","").isalnum())))
        try:
            sensor = next(s for s in payload["sensors"] if s.get("data_structure_type")==23)
            catalog = weatherlink("sensor-catalog")
            definition = next(s for s in catalog["sensor_types"] if str(s["sensor_type"])==str(sensor["sensor_type"]))
            schema = next(s["data_structure"] for s in definition["data_structures"] if str(s["data_structure_type"])=="23")
            daily = rain_inches(r, daily_stems, schema)
            rate = rain_inches(r, rate_stems, schema)
        except Exception:
            print("Rainfall schema lookup unavailable; missing measurements remain null.")
    row = {"observed_at":iso(ts),"temperature_f":num(r,"temp","temp_out","temp_last"),"humidity_pct":num(r,"hum","hum_out","hum_last"),"dew_point_f":num(r,"dew_point","dew_point_last"),"wind_mph":num(r,"wind_speed_last"),"wind_direction_deg":num(r,"wind_dir_last"),"rain_daily_in":daily,"rain_rate_in_hr":rate,"pressure_inhg":num(b,"bar_sea_level","pressure_last","barometer")}
    if row["temperature_f"] is None or row["humidity_pct"] is None: raise ValueError("Outdoor temperature or humidity missing; check sensor mapping.")
    date = dt.datetime.fromtimestamp(ts,dt.timezone.utc).astimezone(ZoneInfo("America/New_York")).date().isoformat()
    row["quality"] = "commissioning" if date < "2027-01-01" else "unreviewed"
    path=ROOT/"observations"/(date+".json")
    rows=load(path,[])
    existing = next((x for x in rows if x["observed_at"]==row["observed_at"]), None)
    if existing is None:
        rows.append(row); rows.sort(key=lambda x:x["observed_at"]); write(path,rows)
    elif any(existing.get(k) is None and row.get(k) is not None for k in ("rain_daily_in","rain_rate_in_hr")):
        for k in ("rain_daily_in","rain_rate_in_hr"):
            if existing.get(k) is None and row.get(k) is not None: existing[k]=row[k]
        write(path,rows)
    latest=ROOT/"latest.json"
    previous=load(latest,{})
    if row["observed_at"]>=previous.get("observed_at",""): write(latest,row)
    print("Outdoor observation processed; private metadata excluded.")
def forecast():
    bucket=NOW.strftime("%Y-%m-%dT%H")
    path=ROOT/"forecasts"/(bucket.replace("T","-")+".json")
    if path.exists(): return
    station = os.environ["WEATHERLINK_STATION_ID"].strip()
    meta=weatherlink("stations")
    s=next(x for x in meta["stations"] if str(x["station_id"])==station)
    lat,lon=num(s,"latitude"),num(s,"longitude")
    if lat is None or lon is None: raise ValueError("Missing forecast location.")
    # Use a coarse regional point, never the exact station coordinates.
    point=f"{lat:.1f},{lon:.1f}"
    h={"User-Agent":"ADK-Augenblick-Wetterfrosch (https://adkaugenblick.github.io/)","Accept":"application/geo+json"}
    url=get("https://api.weather.gov/points/"+point,h)["properties"]["forecastHourly"]
    if not url.startswith("https://api.weather.gov/"): raise ValueError("Unexpected forecast host.")
    props=get(url,h)["properties"]
    periods=[]
    for p in props["periods"][:48]:
        periods.append({"start":p["startTime"],"end":p["endTime"],"temperature":num(p,"temperature"),"unit":p["temperatureUnit"] if p["temperatureUnit"] in ("F","C") else None,"precipitation_pct":num(p.get("probabilityOfPrecipitation") or {},"value"),"summary":str(p.get("shortForecast",""))[:120]})
    if not periods: raise ValueError("No forecast periods.")
    obj={"source":"National Weather Service","scope":"Regional forecast","retrieved_at":NOW.isoformat(),"issued_at":props.get("updateTime") or props.get("generatedAt"),"periods":periods}
    write(path,obj);write(ROOT/"forecast.json",obj)
    print("Regional forecast archived.")
if __name__=="__main__":
    failures=[]
    for label,fn in (("Observation",collect),("Forecast",forecast)):
        try: fn()
        except urllib.error.HTTPError as e:
            print(label+" request failed, HTTP "+str(e.code));failures.append(label)
        except Exception as e:
            print(label+" failed ("+type(e).__name__+"); private details suppressed.");failures.append(label)
    if failures: raise SystemExit(1)
