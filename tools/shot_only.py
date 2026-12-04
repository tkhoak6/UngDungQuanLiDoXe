# -*- coding: utf-8 -*-
import json, urllib.request, asyncio, base64
import websockets
PORT = 9445
OUT = r"C:\Users\Tran Minh Luan\Downloads\Hinh-4.15-ThongBao-E1-E4.png"
tabs = json.load(urllib.request.urlopen(f"http://127.0.0.1:{PORT}/json/list", timeout=10))
ws = [t["webSocketDebuggerUrl"] for t in tabs if t.get("type") == "page"][-1]

async def main():
    async with websockets.connect(ws, max_size=10 * 1024 * 1024) as s:
        await s.send(json.dumps({"id": 90, "method": "Page.captureScreenshot", "params": {"format": "png"}}))
        async for m in s:
            d = json.loads(m)
            if d.get("id") == 90:
                if "result" in d and "data" in d["result"]:
                    open(OUT, "wb").write(base64.b64decode(d["result"]["data"]))
                    print("saved ok")
                else:
                    print("ERR:" + json.dumps(d)[:300])
                break

asyncio.run(main())
