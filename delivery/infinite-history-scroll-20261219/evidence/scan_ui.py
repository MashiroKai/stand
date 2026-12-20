import json, sys, collections

path = sys.argv[1]
with open(path, 'r', encoding='utf-8') as f:
    data = f.read()
arr = json.loads(data)
print('TOTAL', len(arr))
types = collections.Counter(m.get('type') for m in arr if isinstance(m, dict))
print('TYPES', dict(types))
# sizes
def size(m): return len(json.dumps(m, ensure_ascii=False).encode('utf-8'))
sizes = [size(m) for m in arr]
print('TOTAL_BYTES', sum(sizes), 'MAX_MSG_BYTES', max(sizes))
print('FIRST3', [(m.get('type'), m.get('timestamp'), (m.get('text') or m.get('content') or m.get('label') or '')[:50]) for m in arr[:3]])
print('LAST3', [(m.get('type'), m.get('timestamp'), (m.get('text') or m.get('content') or m.get('label') or '')[:50]) for m in arr[-3:]])
# big messages
big = [(sizes[i], i, arr[i].get('type')) for i in range(len(arr)) if sizes[i] > 100*1024]
big.sort(reverse=True)
print('BIG>100K count', len(big), big[:10])
# simulate server paging: limit=50, maxBytes=512KiB trim (project fileChanges lightweight), then ws compact (single 256K, frame 1MiB)
def project(m):
    if m.get('type')=='user' and 'fileChanges' in m and m['fileChanges'] is not None:
        # lightweight summary approximate: drop files diff fields
        mm=dict(m)
        fc=mm.get('fileChanges')
        try:
            light=json.loads(json.dumps(fc))
            def strip(o):
                if isinstance(o,dict):
                    for k in ('diff','patch','content','before','after','hunks','diffText'):
                        if k in o: o.pop(k,None)
                    for v in o.values(): strip(v)
                elif isinstance(o,list):
                    for v in o: strip(v)
            strip(light)
            mm['fileChanges']=light
        except Exception: pass
        return mm
    return m

def trim_page(raw_slice, raw_offset, total, raw_has_more, cap=512*1024):
    if len(raw_slice) <= 1: return raw_slice, total, raw_offset, raw_has_more
    bytes_ = 0
    keep_from = len(raw_slice)-1
    i = len(raw_slice)-1
    while i >= 0:
        proj = project(raw_slice[i])
        sz = size(proj)
        if i == len(raw_slice)-1 or bytes_ + sz <= cap:
            bytes_ += sz
            keep_from = i
            i -= 1
        else:
            break
    final_offset = raw_offset + keep_from
    return raw_slice[keep_from:], total, final_offset, final_offset > 0

total=len(arr)
# initial page limit 50
limit=50
offset=max(0,total-limit)
slice_=arr[offset:total]
msgs,final_offset = slice_, offset
# Note: trim stage then ws compact stage; compute final offset after trim
t_slice, t_total, trim_offset, trim_has_more = trim_page(slice_, offset, total, offset>0)
print('INITIAL raw offset', offset, 'after trim offset', trim_offset, 'count', len(t_slice), 'hasMore', trim_has_more, 'first_type', t_slice[0].get('type'), 'first_ts', t_slice[0].get('timestamp'))
# walk backward
cur = trim_offset
pages=0
rows_est=0
while cur > 0 and pages < 60:
    pages += 1
    clamped = min(cur, total)
    off = max(0, clamped - limit)
    actual = min(limit, clamped)
    raw = arr[off:off+actual]
    ts,tt,fo,fh = trim_page(raw, off, total, off>0)
    # ws compact further trim by frame bytes (after single compact) approximate by size sum <= 1MiB
    if pages <= 5 or fo == 0:
        print('PAGE', pages, 'reqBefore', cur, 'rawOff', off, 'finalOff', fo, 'returned', len(ts), 'hasMore', fh,
              'first_ts', ts[0].get('timestamp') if ts else None, 'last_ts', ts[-1].get('timestamp') if ts else None,
              'types', dict(collections.Counter(m.get('type') for m in ts)))
    cur = fo
print('PAGES_TO_TOP', pages, 'FINAL_OFFSET', cur)
