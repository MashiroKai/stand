package space.mystand.mobile;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.Context;
import android.content.pm.PackageInfo;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.media.audiofx.AcousticEchoCanceler;
import android.media.audiofx.NoiseSuppressor;
import android.os.Build;
import android.os.SystemClock;
import android.util.Base64;
import android.webkit.CookieManager;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import okio.ByteString;

import org.json.JSONObject;
import org.json.JSONTokener;

/**
 * Stand shell bridge (宿主桥).
 *
 * Contract (design note 2026-12-18 约束10c — semantic names, plain JSON in/out,
 * natively implementable on every shell; desktop counterpart probes natively too,
 * so LAN engines are reachable without CORS):
 *
 *   info()                                 -> {appVersion, build, platform, kind}
 *   probe({url})                           -> {ok:true, health:{...}} | {ok:false, error}
 *                                             native GET <url>/api/health
 *   checkUpdate({server, version, platform}) -> {status, json:{...}} | {error}
 *                                             native POST <server>/api/update/client-check
 *                                             body {kind:"mobile-client", version, platform}
 *                                             (stage-1 ② contract; 403 = credential-required)
 *   getJson({url})                         -> {status, json|raw} | {status:0, error}
 *                                             native GET（A-1：/api/static-manifest 只读面）
 *   wsOpen({id,url}) / wsSend({id,data|b64}) / wsClose({id,code,reason})
 *                                          -> {ok:bool}；帧与结局经单一 "wsEvent" 事件
 *                                             {id, type: open|frame|close|error, ...}
 *                                             （A-1：壳内本地原点的 /ws 原生腿，会话
 *                                             cookie 随握手；见下方 A-1 区块注释）
 *
 * 2026-12-23 补麦克风采集（App 内录音）：控制台页在 http://<局域网IP>:6138 非安全上下文
 * 里 WebView 不暴露 navigator.mediaDevices，Web 采集全灭 ⇒ 原生补 16k 单声道 PCM16
 * 分块采集（方法 micSupport/micStart/micPause/micResume/micStop/micCancel）：
 *   micStart({sampleRate, channels, chunkSamples}) -> {ok:true} | {ok:false, error}
 *   micPause() / micResume() / micCancel()         -> {ok:true}
 *   micStop()  -> {ok:true, samples, durationS, chunks,
 *                  lastChunk?: {seq, samples, durationMs, b64}}  // 最后半块随结果回吐（顺序确定）
 *   事件 micChunk {seq, samples, durationMs, b64}                 // 16k 单声道 PCM16 小端裸字节 base64
 *        micLevel {level}                                        // 原始 RMS 0..1（约 10Hz，JS 侧平滑）
 *        micError {error}                                        // 采集线程异常（会话即终）
 * 与 iOS 侧同一契约；页面侧适配在 recordingCapture.js（openBridgeMicSession）。
 */
@CapacitorPlugin(name = "ShellBridge", permissions = {
    @Permission(alias = "microphone", strings = { Manifest.permission.RECORD_AUDIO })
})
public class ShellBridgePlugin extends Plugin {

    private static final int TIMEOUT_MS = 4000;
    private static final String KIND = "mobile-client";
    private static final String PLATFORM = "android";
    private static final String CLIENT_HEADER = "X-Nf-Client-Version";

    @PluginMethod
    public void info(PluginCall call) {
        JSObject out = new JSObject();
        String version = "0.0.0";
        long build = 0;
        try {
            Context ctx = getContext();
            PackageInfo pi = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            if (pi.versionName != null) version = pi.versionName;
            build = Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : pi.versionCode;
        } catch (Exception ignored) {
            // keep placeholders; the launcher page falls back to its baked-in version
        }
        out.put("appVersion", version);
        out.put("build", String.valueOf(build));
        out.put("platform", PLATFORM);
        out.put("kind", KIND);
        call.resolve(out);
    }

    @PluginMethod
    public void probe(PluginCall call) {
        String url = call.getString("url", "");
        if (url == null || url.trim().isEmpty()) {
            JSObject out = new JSObject();
            out.put("ok", false);
            out.put("error", "url is empty");
            call.resolve(out);
            return;
        }
        try {
            Response r = http(url.trim(), "/api/health", "GET", null, null);
            if (r.status < 200 || r.status >= 300) {
                JSObject out = new JSObject();
                out.put("ok", false);
                out.put("error", "HTTP " + r.status + (r.body.isEmpty() ? "" : (": " + abbreviate(r.body))));
                call.resolve(out);
                return;
            }
            Object parsed = new JSONTokener(r.body).nextValue();
            if (!(parsed instanceof JSONObject)) throw new IOException("health is not a JSON object");
            JSObject out = new JSObject();
            out.put("ok", true);
            out.put("health", JSObject.fromJSONObject((JSONObject) parsed));
            call.resolve(out);
        } catch (Exception e) {
            JSObject out = new JSObject();
            out.put("ok", false);
            out.put("error", String.valueOf(e.getMessage() == null ? e : e.getMessage()));
            call.resolve(out);
        }
    }

    @PluginMethod
    public void checkUpdate(PluginCall call) {
        String server = call.getString("server", "");
        String version = call.getString("version", "");
        String platform = call.getString("platform", PLATFORM);
        if (server == null || server.trim().isEmpty()) {
            JSObject out = new JSObject();
            out.put("error", "server is empty");
            call.resolve(out);
            return;
        }
        try {
            JSONObject payload = new JSONObject();
            payload.put("kind", KIND);
            payload.put("version", version == null ? "" : version);
            payload.put("platform", platform == null ? PLATFORM : platform);
            Response r = http(server.trim(), "/api/update/client-check", "POST",
                    payload.toString(), "application/json; charset=utf-8");
            JSObject out = new JSObject();
            out.put("status", r.status);
            try {
                Object parsed = new JSONTokener(r.body).nextValue();
                if (parsed instanceof JSONObject) {
                    out.put("json", JSObject.fromJSONObject((JSONObject) parsed));
                } else {
                    out.put("raw", abbreviate(r.body));
                }
            } catch (Exception parse) {
                out.put("raw", abbreviate(r.body));
            }
            call.resolve(out);
        } catch (Exception e) {
            JSObject out = new JSObject();
            out.put("status", 0);
            out.put("error", String.valueOf(e.getMessage() == null ? e : e.getMessage()));
            call.resolve(out);
        }
    }

    // ── 麦克风采集（壳内原生直录；权限走 Capacitor @Permission 别名 microphone）────

    /** 采集工作线程（loop 内局部持有 accum/seq/total，收尾时经原子量带回）。 */
    private volatile Thread micWorker;
    private volatile AudioRecord micRecord;
    private volatile boolean micRunning;
    private volatile boolean micPaused;
    /** stop=true（回吐最后半块）/ cancel=false（丢弃）——worker 收尾按它分流。 */
    private volatile boolean micFlushOnStop;
    private volatile int micSampleRate = 16000;
    private final AtomicInteger micSeq = new AtomicInteger();
    private final AtomicInteger micTotalSamples = new AtomicInteger();
    private final AtomicReference<JSObject> micLastChunk = new AtomicReference<>(null);

    @PluginMethod
    public void micSupport(PluginCall call) {
        JSObject out = new JSObject();
        out.put("supported", true);
        out.put("platform", PLATFORM);
        call.resolve(out);
    }

    @PluginMethod
    public void micStart(PluginCall call) {
        if (micWorker != null && micWorker.isAlive()) {
            JSObject out = new JSObject();
            out.put("ok", false);
            out.put("error", "busy");
            call.resolve(out);
            return;
        }
        PermissionState st = getPermissionState("microphone");
        if (st == PermissionState.DENIED) {
            JSObject out = new JSObject();
            out.put("ok", false);
            out.put("error", "permission-denied");
            call.resolve(out);
            return;
        }
        if (st != PermissionState.GRANTED) {
            // 系统权限弹窗；授予/拒绝后回 micPermissionCallback 重入。
            try {
                requestPermissionForAlias("microphone", call, "micPermissionCallback");
            } catch (Exception e) {
                JSObject out = new JSObject();
                out.put("ok", false);
                out.put("error", "permission-request-failed: " + e.getMessage());
                call.resolve(out);
            }
            return;
        }
        micStartAfterPermission(call);
    }

    @PermissionCallback
    private void micPermissionCallback(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            JSObject out = new JSObject();
            out.put("ok", false);
            out.put("error", "permission-denied");
            call.resolve(out);
            return;
        }
        micStartAfterPermission(call);
    }

    @SuppressLint("MissingPermission") // 入口已按 PermissionState 把关
    private void micStartAfterPermission(PluginCall call) {
        int rate = call.getInt("sampleRate", 16000);
        if (rate <= 0) rate = 16000;
        int chunkSamples = call.getInt("chunkSamples", rate);
        final int chunk = Math.max(160, chunkSamples);
        try {
            int minBuf = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT);
            if (minBuf <= 0) throw new IllegalStateException("audio-init-unavailable");
            int bufSize = Math.max(minBuf * 2, rate * 2); // ≥1s 余量
            AudioRecord record = new AudioRecord(MediaRecorder.AudioSource.MIC, rate,
                    AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, bufSize);
            if (record.getState() != AudioRecord.STATE_INITIALIZED) {
                record.release();
                throw new IllegalStateException("audio-init-unavailable");
            }
            // 回声消除/降噪（设备支持就开；与页面 Web 侧 echoCancellation/noiseSuppression 同语义，失败忽略）
            try { if (AcousticEchoCanceler.isAvailable()) AcousticEchoCanceler.create(record.getAudioSessionId()); } catch (Throwable ignored) { }
            try { if (NoiseSuppressor.isAvailable()) NoiseSuppressor.create(record.getAudioSessionId()); } catch (Throwable ignored) { }
            micLastChunk.set(null);
            micSeq.set(0);
            micTotalSamples.set(0);
            micSampleRate = rate;
            micFlushOnStop = false;
            micPaused = false;
            micRunning = true;
            record.startRecording();
            micRecord = record;
            Thread worker = new Thread(() -> micLoop(record, rate, chunk), "shellbridge-mic");
            micWorker = worker;
            worker.start();
            JSObject out = new JSObject();
            out.put("ok", true);
            call.resolve(out);
        } catch (Exception e) {
            JSObject out = new JSObject();
            out.put("ok", false);
            out.put("error", String.valueOf(e.getMessage() == null ? e : e.getMessage()));
            call.resolve(out);
        }
    }

    @PluginMethod
    public void micPause(PluginCall call) {
        micPaused = true;
        JSObject out = new JSObject();
        out.put("ok", true);
        call.resolve(out);
    }

    @PluginMethod
    public void micResume(PluginCall call) {
        micPaused = false;
        JSObject out = new JSObject();
        out.put("ok", true);
        call.resolve(out);
    }

    @PluginMethod
    public void micStop(PluginCall call) {
        micFinish(call, true);
    }

    @PluginMethod
    public void micCancel(PluginCall call) {
        micFinish(call, false);
    }

    /** 收尾：停线程（worker 回吐/丢弃最后半块并带回计数），stop 带结果 resolve，cancel 只回 ok。 */
    private void micFinish(PluginCall call, boolean flush) {
        Thread worker = micWorker;
        if (worker == null) {
            JSObject out = new JSObject();
            out.put("ok", !flush);
            if (flush) out.put("error", "not-active");
            call.resolve(out);
            return;
        }
        micFlushOnStop = flush;
        micPaused = false;
        micRunning = false;
        try {
            worker.join(3000);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
        micWorker = null;
        AudioRecord record = micRecord;
        if (record != null) {
            try { record.stop(); } catch (Throwable ignored) { }
            try { record.release(); } catch (Throwable ignored) { }
            micRecord = null;
        }
        JSObject out = new JSObject();
        if (flush) {
            int total = micTotalSamples.get();
            out.put("ok", true);
            out.put("samples", total);
            out.put("durationS", total / (double) Math.max(1, micSampleRate));
            out.put("chunks", micSeq.get());
            JSObject last = micLastChunk.get();
            if (last != null) out.put("lastChunk", last);
        } else {
            out.put("ok", true);
        }
        call.resolve(out);
    }

    /** 采集线程：50ms 一读；暂停即整帧丢弃（不计样本、不出块，seq 连续）；约 10Hz 发原始 RMS。 */
    private void micLoop(AudioRecord record, int rate, int chunkSamples) {
        final int frameSamples = Math.max(320, rate / 20);
        short[] frame = new short[frameSamples];
        short[] accum = new short[chunkSamples + frameSamples];
        int accumCount = 0;
        int seq = 0;
        int total = 0;
        boolean failed = false;
        long lastLevelAt = 0;
        try {
            while (micRunning) {
                if (micPaused) {
                    Thread.sleep(20);
                    continue;
                }
                int n = record.read(frame, 0, frameSamples);
                if (n <= 0) {
                    Thread.sleep(10);
                    continue;
                }
                double sum = 0;
                for (int i = 0; i < n; i++) {
                    int s = frame[i];
                    sum += (double) s * s;
                    accum[accumCount++] = (short) s;
                }
                total += n;
                while (accumCount >= chunkSamples) {
                    notifyListeners("micChunk", chunkPayload(accum, chunkSamples, seq, rate));
                    seq++;
                    int rest = accumCount - chunkSamples;
                    if (rest > 0) System.arraycopy(accum, chunkSamples, accum, 0, rest);
                    accumCount = rest;
                }
                long now = SystemClock.elapsedRealtime();
                if (now - lastLevelAt >= 100) {
                    lastLevelAt = now;
                    double rms = Math.sqrt(sum / n) / 32768.0 * Math.sqrt(2);
                    JSObject payload = new JSObject();
                    payload.put("level", Math.max(0, Math.min(1, rms)));
                    notifyListeners("micLevel", payload);
                }
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } catch (Exception e) {
            failed = true;
            JSObject payload = new JSObject();
            payload.put("error", "mic-loop-failed: " + (e.getMessage() == null ? e : e.getMessage()));
            notifyListeners("micError", payload);
        } finally {
            JSObject last = null;
            int flushed = 0;
            if (micFlushOnStop && !failed && accumCount > 0) {
                flushed = accumCount;
                last = chunkPayload(accum, accumCount, seq, rate);
            }
            try { record.stop(); } catch (Throwable ignored) { }
            try { record.release(); } catch (Throwable ignored) { }
            micTotalSamples.set(total + flushed);
            micSeq.set(seq + (last != null ? 1 : 0));
            micLastChunk.set(last);
            micRecord = null;
        }
    }

    /** PCM16 小端裸字节块 → micChunk / lastChunk 载荷（在采集线程调用）。 */
    private static JSObject chunkPayload(short[] accum, int count, int seq, int rate) {
        byte[] bytes = new byte[count * 2];
        for (int i = 0; i < count; i++) {
            int v = accum[i];
            bytes[i * 2] = (byte) (v & 0xff);
            bytes[i * 2 + 1] = (byte) ((v >> 8) & 0xff);
        }
        JSObject payload = new JSObject();
        payload.put("seq", seq);
        payload.put("samples", count);
        payload.put("durationMs", (int) Math.round(count * 1000.0 / Math.max(1, rate)));
        payload.put("b64", Base64.encodeToString(bytes, Base64.NO_WRAP));
        return payload;
    }

    private static final class Response {
        final int status;
        final String body;
        Response(int status, String body) {
            this.status = status;
            this.body = body;
        }
    }

    private static Response http(String base, String path, String method, String body, String contentType)
            throws IOException {
        String trimmed = base.replaceAll("/+$", "");
        HttpURLConnection conn = (HttpURLConnection) new URL(trimmed + path).openConnection();
        conn.setConnectTimeout(TIMEOUT_MS);
        conn.setReadTimeout(TIMEOUT_MS);
        conn.setRequestMethod(method);
        conn.setRequestProperty("Accept", "application/json");
        conn.setRequestProperty(CLIENT_HEADER, "mobile-shell");
        if (body != null) {
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", contentType);
            OutputStream os = conn.getOutputStream();
            try {
                os.write(body.getBytes(StandardCharsets.UTF_8));
            } finally {
                os.close();
            }
        }
        int status = conn.getResponseCode();
        return new Response(status, readAll(conn));
    }

    private static String readAll(HttpURLConnection conn) throws IOException {
        InputStream in;
        try {
            in = conn.getInputStream();
        } catch (IOException e) {
            in = conn.getErrorStream();
        }
        if (in == null) return "";
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        byte[] chunk = new byte[8192];
        int n;
        try {
            while ((n = in.read(chunk)) > 0) buf.write(chunk, 0, n);
        } finally {
            in.close();
        }
        return new String(buf.toByteArray(), StandardCharsets.UTF_8);
    }

    private static String abbreviate(String s) {
        String t = s == null ? "" : s.trim().replaceAll("\\s+", " ");
        return t.length() > 160 ? t.substring(0, 160) + "…" : t;
    }

    // ── A-1 原生通道（切片⑥ 台账 #5954）：getJson + WebSocket 桥 ──────────────
    //
    // 壳内本地原点（www/console/，copy-bundle.mjs 生成 boot.js）下的控制台把
    // 引擎面的调用重写到引擎基址：HTTP 走 CapacitorHttp（capacitor.config.json
    // 启用，fetch/XHR 原生层直连、免 CORS、CookieManager 共享 cookie 库），
    // WebSocket 走本桥 wsOpen/wsSend/wsClose + 单一 "wsEvent" 事件通道。会话
    // cookie 由 CookieManager 取出随握手头带上 ⇒ /ws 握手与引擎 origin 页面同权
    // （web/js/localTicketSeat.js:7 硬约束：WS 面只认会话 cookie）。
    //
    // OkHttp 由 Capacitor Android 运行时自带；readTimeout 置 0（WS 长连不超时，
    // 心跳归 ws.js 面）。okhttp3.Response 不导入（与本插件内 Response 类同名），
    // 监听器签名用全限定名。

    private static final Map<String, WebSocket> wsSockets = new ConcurrentHashMap<>();
    private static volatile OkHttpClient wsHttpClient;

    private static OkHttpClient wsHttpClient() {
        if (wsHttpClient == null) {
            synchronized (ShellBridgePlugin.class) {
                if (wsHttpClient == null) {
                    wsHttpClient = new OkHttpClient.Builder()
                            .connectTimeout(15, TimeUnit.SECONDS)
                            .readTimeout(0, TimeUnit.MILLISECONDS)
                            .build();
                }
            }
        }
        return wsHttpClient;
    }

    /** 通用原生 GET（/api/static-manifest 等只读面）：{status, json|raw} | {status:0, error}。 */
    @PluginMethod
    public void getJson(PluginCall call) {
        String url = call.getString("url", "");
        if (url == null || url.trim().isEmpty()) {
            JSObject out = new JSObject();
            out.put("status", 0);
            out.put("error", "url is empty");
            call.resolve(out);
            return;
        }
        try {
            Response r = httpFull(url.trim(), "GET");
            JSObject out = new JSObject();
            out.put("status", r.status);
            try {
                Object parsed = new JSONTokener(r.body).nextValue();
                if (parsed instanceof JSONObject) {
                    out.put("json", JSObject.fromJSONObject((JSONObject) parsed));
                } else {
                    out.put("raw", abbreviate(r.body));
                }
            } catch (Exception parse) {
                out.put("raw", abbreviate(r.body));
            }
            call.resolve(out);
        } catch (Exception e) {
            JSObject out = new JSObject();
            out.put("status", 0);
            out.put("error", String.valueOf(e.getMessage() == null ? e : e.getMessage()));
            call.resolve(out);
        }
    }

    private static Response httpFull(String url, String method) throws IOException {
        HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
        conn.setConnectTimeout(TIMEOUT_MS);
        conn.setReadTimeout(TIMEOUT_MS);
        conn.setRequestMethod(method);
        conn.setRequestProperty("Accept", "application/json");
        int status = conn.getResponseCode();
        return new Response(status, readAll(conn));
    }

    /** 开一条原生 WebSocket：{id, url} → {ok:true}；帧/结局经 "wsEvent" {id, type, ...} 回吐。 */
    @PluginMethod
    public void wsOpen(PluginCall call) {
        String id = call.getString("id", "");
        String url = call.getString("url", "");
        if (id == null || id.trim().isEmpty() || url == null || url.trim().isEmpty()) {
            JSObject out = new JSObject();
            out.put("ok", false);
            out.put("error", "id/url is empty");
            call.resolve(out);
            return;
        }
        if (wsSockets.containsKey(id)) {
            JSObject out = new JSObject();
            out.put("ok", false);
            out.put("error", "id already open");
            call.resolve(out);
            return;
        }
        try {
            Request.Builder rb = new Request.Builder().url(url.trim());
            String cookie = CookieManager.getInstance().getCookie(url.trim());
            if (cookie != null && !cookie.isEmpty()) rb.header("Cookie", cookie);
            WebSocket ws = wsHttpClient().newWebSocket(rb.build(), new WsListener(id));
            wsSockets.put(id, ws);
            JSObject out = new JSObject();
            out.put("ok", true);
            call.resolve(out);
        } catch (Exception e) {
            JSObject out = new JSObject();
            out.put("ok", false);
            out.put("error", String.valueOf(e.getMessage() == null ? e : e.getMessage()));
            call.resolve(out);
        }
    }

    /** 发帧：{id, data: string} 文本 或 {id, b64: base64} 二进制 → {ok:bool}。 */
    @PluginMethod
    public void wsSend(PluginCall call) {
        String id = call.getString("id", "");
        WebSocket ws = wsSockets.get(id == null ? "" : id);
        if (ws == null) {
            JSObject out = new JSObject();
            out.put("ok", false);
            out.put("error", "no such ws session");
            call.resolve(out);
            return;
        }
        String text = call.getString("data");
        boolean ok;
        if (text != null) {
            ok = ws.send(text);
        } else {
            String b64 = call.getString("b64");
            if (b64 == null) {
                JSObject out = new JSObject();
                out.put("ok", false);
                out.put("error", "no data/b64");
                call.resolve(out);
                return;
            }
            try {
                ok = ws.send(ByteString.of(Base64.decode(b64, Base64.DEFAULT)));
            } catch (Exception e) {
                JSObject out = new JSObject();
                out.put("ok", false);
                out.put("error", "b64 malformed");
                call.resolve(out);
                return;
            }
        }
        JSObject out = new JSObject();
        out.put("ok", ok);
        if (!ok) out.put("error", "send rejected (closing or closed)");
        call.resolve(out);
    }

    /** 关闭：{id, code?, reason?} → {ok:true}（重复关/已亡亦 ok，幂等）。 */
    @PluginMethod
    public void wsClose(PluginCall call) {
        String id = call.getString("id", "");
        WebSocket ws = wsSockets.remove(id == null ? "" : id);
        if (ws != null) {
            Integer codeBoxed = call.getInt("code");
            int code = codeBoxed == null ? 1000 : codeBoxed;
            String reason = call.getString("reason", "");
            ws.close(code, reason == null ? "" : reason);
        }
        JSObject out = new JSObject();
        out.put("ok", true); // 已亡/重复关：幂等
        call.resolve(out);
    }

    /** 单一事件出口（mic 同款：notifyListeners 直呼，线程安全）。 */
    private void wsEmit(String id, JSObject payload) {
        payload.put("id", id);
        notifyListeners("wsEvent", payload);
    }

    /** 每会话监听器：open/frame/close/failure 折进 "wsEvent"；failure = error + close(1006)。 */
    private final class WsListener extends WebSocketListener {
        private final String id;

        WsListener(String id) {
            this.id = id;
        }

        @Override
        public void onOpen(WebSocket webSocket, okhttp3.Response response) {
            String proto = response.header("Sec-WebSocket-Protocol");
            JSObject out = new JSObject();
            out.put("type", "open");
            out.put("protocol", proto == null ? "" : proto);
            wsEmit(id, out);
        }

        @Override
        public void onMessage(WebSocket webSocket, String text) {
            JSObject out = new JSObject();
            out.put("type", "frame");
            out.put("text", text);
            wsEmit(id, out);
        }

        @Override
        public void onMessage(WebSocket webSocket, ByteString bytes) {
            JSObject out = new JSObject();
            out.put("type", "frame");
            out.put("b64", bytes.base64());
            wsEmit(id, out);
        }

        @Override
        public void onClosing(WebSocket webSocket, int code, String reason) {
            webSocket.close(code, reason);
        }

        @Override
        public void onClosed(WebSocket webSocket, int code, String reason) {
            wsSockets.remove(id);
            JSObject out = new JSObject();
            out.put("type", "close");
            out.put("code", code);
            out.put("reason", reason == null ? "" : reason);
            out.put("wasClean", true);
            wsEmit(id, out);
        }

        @Override
        public void onFailure(WebSocket webSocket, Throwable t, okhttp3.Response response) {
            wsSockets.remove(id);
            String msg = t == null ? "ws failure" : String.valueOf(t.getMessage() == null ? t : t.getMessage());
            JSObject err = new JSObject();
            err.put("type", "error");
            err.put("message", msg);
            wsEmit(id, err);
            JSObject out = new JSObject();
            out.put("type", "close");
            out.put("code", 1006);
            out.put("reason", msg);
            out.put("wasClean", false);
            wsEmit(id, out);
        }
    }
}
