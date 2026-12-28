#!/usr/bin/env python3
"""Receive-only Davis US CC1101 receiver. No raw wind packets persisted.

US frequency order and RF settings informed by cmatteri/CC1101-Weather-Receiver
(MIT, https://github.com/cmatteri/CC1101-Weather-Receiver) and verified on this Pi.
"""
import argparse, binascii, datetime as dt, json, math, os, queue, random
import signal, threading, time, urllib.request, urllib.error, secrets

URL = "https://alrhbqwxvawmlvsetgch.supabase.co"
TOPIC = "wetterfrosch-wind"
PUBLIC_KEY = "sb_publishable_qsl3mDHMEZO1LGVuBkrTfQ_nJT56s4O"
DEVICE_EMAIL = "station-1@wetterfrosch.example"
PERIOD = 2.5625
CHANNELS = [int(s, 16) for s in """
230dec 22b4fe 2312db 237f8a 233082 22dc84
239d31 235316 22f537 2366d9 2321ae 22c3d2
234445 238e5d 230409 22cdb1 233a61 2370b9
22e665 23a711 231cbe 22bedf 234933 23847e
22fa29 23a221 22d794 232b90 235cf6 23934d
22b9f1 2308fb 2375a9 233572 22e175 234e23
23ac03 236bc9 22f046 2317cd 235807 22c8c2
23896d 233f54 22ff1b 2361e8 22d2a1 237a9b
22eb56 23269f 23983e
""".split()]
REGS = {
    0x00:0x01,0x02:0x06,0x04:0xCB,0x05:0x89,0x06:10,
    0x07:0x20,0x08:0x00,0x0B:0x06,0x0C:0x00,
    0x10:0xB9,0x11:0x83,0x12:0x12,0x13:0x22,0x15:0x24,
    0x16:0x07,0x17:0x30,0x18:0x18,0x19:0x36,0x23:0xE9,
    0x24:0x2A,0x25:0x00,0x26:0x1F,0x2C:0x81,0x2D:0x35,0x2E:0x09,
}
REVERSE = bytes(int(f"{b:08b}"[::-1], 2) for b in range(256))
STOP = threading.Event()

def iso(t):
    return dt.datetime.fromtimestamp(t,dt.timezone.utc).isoformat(timespec="milliseconds")

def decode(p):
    if len(p) != 10:
        return None
    crc_data = p[:6] if p[8:10] == b"\xff\xff" else p[:6] + p[8:10]
    if binascii.crc_hqx(crc_data,0) != int.from_bytes(p[6:8],"big"):
        return None
    if (p[0] & 7) != 0 or p[1] == 255:
        return None
    return {"station":1,"speed_mph":p[1],
            "direction_deg":round(p[2]*1.40625+0.3)%360,
            "sensor_gust_mph":p[3] if p[0]>>4 == 9 and p[3]!=255 else None}

class Radio:
    def __init__(self):
        import spidev
        self.s = spidev.SpiDev()
        self.s.open(0,0)
        self.s.max_speed_hz=500000
        self.s.mode=0
        self.cmd(0x30)
        time.sleep(.1)
        part, version = self.read(0xf0), self.read(0xf1)
        if part != 0 or version in (0,255):
            raise RuntimeError(f"CC1101 not responding: {part:02x}/{version:02x}")
        print(f"CC1101 SPI verified: {part:02x}/{version:02x}",flush=True)
        for address,value in REGS.items():
            self.write(address,value)
    def cmd(self,v):
        # Only reset, idle, flush RX, and receive strobes are used.
        assert v in (0x30,0x36,0x3A,0x34)
        self.s.xfer2([v])
    def write(self,a,v):
        self.s.xfer2([a,v])
    def read(self,a):
        return self.s.xfer2([a,0])[1]
    def tune(self,index):
        self.cmd(0x36)
        self.cmd(0x3A)
        f=CHANNELS[index]
        for j in range(3):
            self.write(0x0D+j,(f>>(16-8*j))&255)
        self.cmd(0x34)
    def packet(self,index,until):
        while not STOP.is_set() and time.monotonic()<until:
            n=self.read(0xFB)
            if n&128:
                self.tune(index)
            elif n>=10:
                packet=bytes(self.s.xfer2([0xFF]+[0]*10)[1:]).translate(REVERSE)
                sample=decode(packet)
                if sample is not None:
                    return sample,time.monotonic()
                self.tune(index)
            time.sleep(.003)
        return None
    def close(self):
        self.cmd(0x36)
        self.s.close()

def receive(radio):
    while not STOP.is_set():
        order=list(range(len(CHANNELS)))
        random.shuffle(order)
        for idx in order:
            if STOP.is_set():return
            radio.tune(idx)
            found=radio.packet(idx,time.monotonic()+.20)
            if found:break
        else:
            continue
        sample, last=found
        yield sample
        missed=0
        while missed<7 and not STOP.is_set():
            idx=(idx+1)%len(CHANNELS)
            expected=last+PERIOD
            radio.tune(idx)
            found=radio.packet(idx,expected+.38)
            if found:
                sample,last=found
                missed=0
                yield sample
            else:
                last=expected
                missed+=1

class Aggregate:
    def __init__(self,bucket):
        self.bucket=bucket
        self.n=0
        self.total=self.x=self.y=0.0
        self.peak=0
        self.gust=None
    def add(self,s):
        speed=s["speed_mph"]
        direction=math.radians(s["direction_deg"])
        self.n+=1
        self.total+=speed
        self.peak=max(self.peak,speed)
        self.x+=speed*math.sin(direction)
        self.y+=speed*math.cos(direction)
        g=s["sensor_gust_mph"]
        if g is not None:
            self.gust=max(self.gust or 0,g)
    def row(self):
        if not self.n:return None
        direction=None if self.total==0 or math.hypot(self.x,self.y)<self.total*.1 else round(math.degrees(math.atan2(self.x,self.y)))%360
        return {"bucket_start":iso(self.bucket),"station":1,"wind_mean_mph":round(self.total/self.n,2),
                "peak_sample_mph":self.peak,"prevailing_direction_deg":direction,"sample_count":self.n,
                "sensor_gust_max_mph":self.gust}

class DeviceAuth:
    """Local station credential, not a Supabase admin key. JWTs in memory only."""
    def __init__(self,path):
        self.path=path
        self.token=None
        self.expires=0.0
        self.password=None
        if os.path.exists(path):
            with open(path) as f:
                self.password=f.read().strip()
    @staticmethod
    def request(path,data,headers=None,timeout=15):
        h={"apikey":PUBLIC_KEY,"Content-Type":"application/json"}
        if headers:h.update(headers)
        req=urllib.request.Request(URL+path,data=json.dumps(data,separators=(",",":")).encode(),headers=h,method="POST")
        with urllib.request.urlopen(req,timeout=timeout) as response:
            return response.status,response.read()
    def login(self):
        if not self.password:raise RuntimeError("Station has not been paired")
        _,body=self.request("/auth/v1/token?grant_type=password",{"email":DEVICE_EMAIL,"password":self.password})
        result=json.loads(body)
        if result.get("user",{}).get("app_metadata",{}).get("wetterfrosch_device")!="station-1":
            raise RuntimeError("Login is not authorized for this station")
        self.token=result["access_token"]
        self.expires=time.monotonic()+int(result.get("expires_in",3600))-90
    def headers(self):
        if self.token is None or time.monotonic()>=self.expires:self.login()
        return {"apikey":PUBLIC_KEY,"Authorization":"Bearer "+self.token,"Content-Type":"application/json"}
    def pair(self,pair_token):
        if not self.password:
            self.password=secrets.token_urlsafe(48)
            fd=os.open(self.path,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
            with os.fdopen(fd,"w") as f:f.write(self.password+"\n")
        try:
            self.login()
        except urllib.error.HTTPError as e:
            if e.code not in (400,401,403):raise
            if not pair_token:raise RuntimeError("A one-time pairing token is required")
            try:
                self.request("/functions/v1/pair-wind-receiver",{"token":pair_token,"password":self.password})
            except urllib.error.HTTPError as pair_error:
                if pair_error.code!=409:raise
            self.login()
        status,_=self.request("/realtime/v1/api/broadcast/"+TOPIC+"/events/health?private=true",{"paired":True},self.headers())
        print(f"Station authenticated and private broadcast accepted (HTTP {status}).",flush=True)

class Relay:
    def __init__(self,auth):
        self.auth=auth
        self.latest=queue.Queue(1)
        self.summaries=queue.Queue(8)
        self.sent=0
        self.saved=0
        self.last_error=0
        threading.Thread(target=self.work,daemon=True).start()
    def submit(self,sample):
        try:self.latest.get_nowait()
        except queue.Empty:pass
        self.latest.put_nowait(sample)
    def aggregate(self,row):
        if row is None:return
        try:self.summaries.put_nowait(row)
        except queue.Full:print("Forecast summary queue full; interval dropped",flush=True)
    def post(self,path,data,extra=None):
        headers=self.auth.headers()
        if extra:headers.update(extra)
        req=urllib.request.Request(URL+path,data=json.dumps(data,separators=(",",":")).encode(),headers=headers,method="POST")
        with urllib.request.urlopen(req,timeout=4) as response:
            return response.status
    def error(self,e):
        if time.monotonic()-self.last_error>30:
            print("Relay request failed:",type(e).__name__,getattr(e,"code",""),flush=True)
            self.last_error=time.monotonic()
    def work(self):
        row=None
        retry=0.0
        while not STOP.is_set():
            try:
                sample=self.latest.get(timeout=.3)
                # Never replay delayed raw samples after a connection problem.
                if time.time()-sample["timestamp_ms"]/1000<8:
                    self.post("/realtime/v1/api/broadcast/"+TOPIC+"/events/wind?private=true",sample)
                    self.sent+=1
                    if self.sent==1:print("First verified station broadcast accepted.",flush=True)
            except queue.Empty:pass
            except Exception as e:
                self.error(e)
                STOP.wait(3)
            if time.monotonic()<retry:continue
            if row is None:
                try:row=self.summaries.get_nowait()
                except queue.Empty:continue
            try:
                self.post("/rest/v1/wind_quarter_hour?on_conflict=bucket_start",row,
                          {"Prefer":"resolution=merge-duplicates,return=minimal"})
                row=None
                self.saved+=1
            except Exception as e:
                self.error(e)
                retry=time.monotonic()+60

def main():
    p=argparse.ArgumentParser()
    p.add_argument("--verify",action="store_true",help="Print five actual samples; do not upload.")
    p.add_argument("--self-test",action="store_true")
    p.add_argument("--credential-file",default=os.path.expanduser("~/wetterfrosch-live/station.password"))
    p.add_argument("--pair",action="store_true",help="Pair with the one-time token from the installer environment")
    args=p.parse_args()
    if args.self_test:
        test=decode(bytes.fromhex("200076be83806a59ffff"))
        assert test["speed_mph"]==0 and test["direction_deg"]==166
        assert decode(bytes.fromhex("200176be83806a59ffff")) is None
        a=Aggregate(0)
        a.add({"speed_mph":10,"direction_deg":359,"sensor_gust_mph":15})
        a.add({"speed_mph":20,"direction_deg":1,"sensor_gust_mph":None})
        assert a.row()["wind_mean_mph"]==15 and a.row()["prevailing_direction_deg"]==0 and a.row()["sample_count"]==2
        print("CRC, station, wind decoding and quarter-hour aggregation tests passed")
        return
    if args.pair:
        try:DeviceAuth(args.credential_file).pair(os.environ.pop("WF_PAIR_TOKEN",""))
        except urllib.error.HTTPError as e:
            print(f"Pairing failed: HTTP {e.code}. No credential information printed.",flush=True)
            raise SystemExit(1)
        return
    relay=None
    if not args.verify:
        auth=DeviceAuth(args.credential_file)
        auth.login()
        relay=Relay(auth)
    for sig in (signal.SIGINT,signal.SIGTERM):
        signal.signal(sig,lambda *unused:STOP.set())
    if args.verify:
        timer=threading.Timer(180,STOP.set)
        timer.daemon=True
        timer.start()
    radio=Radio()
    print("Finding Davis station 1 (receive-only)",flush=True)
    aggregate=None
    count=0
    gust=gust_time=None
    last_report=time.monotonic()
    try:
        for sample in receive(radio):
            now=time.time()
            count+=1
            if sample["sensor_gust_mph"] is not None:
                gust,gust_time=sample["sensor_gust_mph"],now
            if args.verify:
                print(f"Verified sample {count}: {sample['speed_mph']} mph, {sample['direction_deg']} degrees, sensor gust {sample['sensor_gust_mph']}",flush=True)
                if count>=5:return
                continue
            bucket=int(now//900)*900
            if aggregate is None or bucket>aggregate.bucket:
                if aggregate is not None:relay.aggregate(aggregate.row())
                aggregate=Aggregate(bucket)
            if bucket==aggregate.bucket:aggregate.add(sample)
            relay.submit({"station":1,"speed_mph":sample["speed_mph"],"direction_deg":sample["direction_deg"],
                          "gust_mph":gust if gust_time is not None and now-gust_time<=120 else None,
                          "gust_timestamp_ms":int(gust_time*1000) if gust_time is not None and now-gust_time<=120 else None,
                          "timestamp_ms":int(now*1000)})
            if time.monotonic()-last_report>30:
                print(f"Health: verified packets={count}; broadcasts accepted={relay.sent}; summaries saved={relay.saved}",flush=True)
                last_report=time.monotonic()
        if args.verify:
            print(f"Verification ended: {count}/5 samples.",flush=True)
            if count<5:raise SystemExit(1)
    finally:radio.close()

if __name__=="__main__":main()
