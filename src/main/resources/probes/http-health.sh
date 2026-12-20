#!/usr/bin/env bash
# Probe template: http-health <url> [--expect-status 200|2xx] [--field key=value] [--contains text]
# exit 0 = HTTP check matches; 1 = unreachable / mismatch; 2 = bad args.
set -u
if [ "$#" -lt 1 ]; then
  echo "usage: http-health <url> [--expect-status 200|2xx] [--field key=value] [--contains text]" >&2
  echo "error: bad arguments"; exit 2
fi
url=$1; shift
expect="200"; field=""; contains=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --expect-status)
      [ "$#" -ge 2 ] || { echo "error: --expect-status needs value"; exit 2; }
      expect=$2; shift 2 ;;
    --field)
      [ "$#" -ge 2 ] || { echo "error: --field needs value"; exit 2; }
      field=$2; shift 2 ;;
    --contains)
      [ "$#" -ge 2 ] || { echo "error: --contains needs value"; exit 2; }
      contains=$2; shift 2 ;;
    *) echo "error: unknown argument: $1"; exit 2 ;;
  esac
done
case "$url" in http://*|https://*) ;; *) echo "error: invalid url: $url"; exit 2 ;; esac
if command -v python3 >/dev/null 2>&1; then
python3 - "$url" "$expect" "$field" "$contains" <<'PY'
import sys, urllib.request, json
url, expect, field, contains = sys.argv[1:5]
try:
    req = urllib.request.Request(url, headers={"User-Agent": "stand-probe/1"})
    with urllib.request.urlopen(req, timeout=10) as resp:
        status = resp.getcode()
        body = resp.read().decode("utf-8", "replace")
except Exception as e:
    print("request failed: %s (%s)" % (url, e))
    sys.exit(1)
def status_ok(code, exp):
    if len(exp) == 3 and exp.endswith("xx") and exp[0].isdigit():
        return str(code).startswith(exp[0])
    try:
        return code == int(exp)
    except ValueError:
        return False
if not status_ok(status, expect):
    print("HTTP %d (expected %s) %s" % (status, expect, url))
    sys.exit(1)
if field:
    if "=" not in field:
        print("error: --field expects key=value"); sys.exit(2)
    key, want = field.split("=", 1)
    try:
        data = json.loads(body)
    except Exception:
        print("HTTP %d body is not JSON (field %s not checked)" % (status, key))
        sys.exit(1)
    cur = data
    for part in key.split("."):
        if isinstance(cur, dict) and part in cur:
            cur = cur[part]
        else:
            cur = None
            break
    ok = cur is not None and (str(cur).lower() == want.lower() if isinstance(cur, bool) else str(cur) == want)
    if not ok:
        print("HTTP %d field %s=%r (expected %s)" % (status, key, cur, want))
        sys.exit(1)
if contains and contains not in body:
    print("HTTP %d body does not contain %r" % (status, contains))
    sys.exit(1)
suffix = ""
if field:
    key = field.split("=", 1)[0]
    suffix = " field %s=%s" % (key, field.split("=", 1)[1])
print("HTTP %d %s ok%s" % (status, url, suffix))
sys.exit(0)
PY
exit $?
fi
body_file=$(mktemp 2>/dev/null || mktemp "${TMPDIR:-/tmp}/httphealth.XXXXXX")
if ! code=$(curl -sS -m 10 -o "$body_file" -w '%{http_code}' "$url" 2>/dev/null); then
  rm -f "$body_file"; echo "request failed: $url"; exit 1
fi
ok=0
case "$expect" in
  *xx) first=${expect%"xx"}; case "$code" in "$first"*) ok=1 ;; esac ;;
  *) [ "$code" = "$expect" ] && ok=1 ;;
esac
if [ "$ok" -ne 1 ]; then rm -f "$body_file"; echo "HTTP $code (expected $expect) $url"; exit 1; fi
if [ -n "$contains" ] && ! grep -q -- "$contains" "$body_file" 2>/dev/null; then
  rm -f "$body_file"; echo "HTTP $code body does not contain $contains"; exit 1
fi
if [ -n "$field" ]; then
  key=${field%%=*}; val=${field#*=}
  if ! grep -q "\"$key\"[[:space:]]*:[[:space:]]*\"$val\"" "$body_file" 2>/dev/null; then
    rm -f "$body_file"; echo "HTTP $code field $key != $val"; exit 1
  fi
fi
rm -f "$body_file"; echo "HTTP $code $url ok"; exit 0
