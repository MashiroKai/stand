import json, sys, collections
path=sys.argv[1]
arr=json.load(open(path,encoding='utf-8'))
total=len(arr)
def jsize(m): return len(json.dumps(m, ensure_ascii=False).encode('utf-8'))
def project(m):
    if m.get('type')=='user' and m.get('fileChanges') is not None:
        mm=dict(m); fc=json.loads(json.dumps(m['fileChanges']))
        def strip(o):
            if isinstance(o,dict):
                for k in ('diff','patch','content','before','after','hunks','diffText'):
                    o.pop(k,None)
                for v in o.values(): strip(v)
            elif isinstance(o,list):
                for v in o: strip(v)
        strip(fc); mm['fileChanges']=fc; return mm
    return m
def page(before, limit):
    clamped=max(0,min(before,total))
    offset=max(0,clamped-limit)
    actual=min(limit,clamped)
    raw=arr[offset:offset+actual]
    # trimHistoryPageByBytes 512KiB with projected fileChanges
    if len(raw)>1:
        bytes_=0; keep=len(raw)-1; i=len(raw)-1
        while i>=0:
            sz=jsize(project(raw[i]))
            if i==len(raw)-1 or bytes_+sz<=512*1024:
                bytes_+=sz; keep=i; i-=1
            else: break
        raw=raw[keep:]; offset=offset+keep
    else:
        bytes_=jsize(project(raw[0])) if raw else 0
    return raw, offset, offset>0, sum(jsize(project(m)) for m in raw)
def brief(m):
    t=m.get('type')
    txt=(m.get('text') or m.get('content') or m.get('question') or m.get('toolName') or '')
    if isinstance(txt,list): txt=json.dumps(txt,ensure_ascii=False)
    return {'type':t,'ts':m.get('timestamp'),'len':jsize(m),'head':str(txt)[:90]}
print('TOTAL',total)
print('TYPE_COUNTS',dict(collections.Counter(m.get('type') for m in arr)))
for limit in (20,50):
    msgs,off,has,byt=page(total,limit)
    print(f'INITIAL limit={limit} offset={off} count={len(msgs)} bytes={byt} hasMore={has} first={brief(msgs[0])}')
# forward pages from offset 1550 with limit 50
cur=1550
for step in range(1,40):
    msgs,off,has,byt=page(cur,50)
    if step<=3 or off==0 or step==30:
        print(f'PAGE step={step} beforeIndex={cur} -> offset={off} count={len(msgs)} bytes={byt} hasMore={has} first={brief(msgs[0]) if msgs else None} last={brief(msgs[-1]) if msgs else None}')
    cur=off
    if cur<=0: break
print('REACHED_OFFSET',cur,'steps',step)
